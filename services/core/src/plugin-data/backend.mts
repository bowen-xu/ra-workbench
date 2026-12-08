import {chmod, open, readFile} from 'node:fs/promises';
import path from 'node:path';
import {decodeBackendMessage, encodeFrame, FrameReader, type BackendMessage, type ExactJsonValue, type HostMessage}
  from '@research-assistant/workbench-backend-sdk/plugin-backend';
import {OutputStream, PipeProcess, type PipeInput} from '../agent/process.mts';
import type {RuntimePluginCatalog} from '../runtime-plugins/index.mts';
import {digest} from '../runtime-plugins/files.mts';
import {forCatalog, TemporaryDirectory, type StagingSession} from '../runtime-plugins/native/staging.mts';
import type {PluginData} from './declaration.mts';
import {PluginDataError} from './errors.mts';

const START_MS = 10_000, SHUTDOWN_MS = 2_000, MAX_DIAGNOSTIC_BYTES = 16 * 1024;
const NODE_SHEBANG = /^#!\/usr\/bin\/env[ \t]+node[ \t]*$/u;

function isNodeShebang(bytes: Uint8Array): boolean {
  const newline = bytes.indexOf(0x0a);
  const limit = newline === -1 ? Math.min(bytes.length, 128) : Math.min(newline, 128);
  const firstLine = Buffer.from(bytes.subarray(0, limit)).toString('utf8').replace(/\r$/u, '');
  return NODE_SHEBANG.test(firstLine);
}

/** Refuse v2 if an older installed SDK silently ignores the version argument. */
function requireExactProtocol(): void {
  try {
    const encoded = encodeFrame({type: 'complete', id: 'probe', result: {integer: 9007199254740993n, zero: -0}}, 2);
    const decoded = decodeBackendMessage(encoded.subarray(0, -1), 2);
    if (decoded.type === 'complete' && typeof decoded.result === 'object' && decoded.result !== null
      && !Array.isArray(decoded.result) && 'integer' in decoded.result && decoded.result.integer === 9007199254740993n
      && 'zero' in decoded.result && Object.is(decoded.result.zero, -0)) return;
  } catch {/* A v1 SDK cannot encode this probe. */}
  throw new PluginDataError('plugin_backend_protocol_incompatible', '已安装的 SDK 不支持插件后台协议版本 2。', 'notStarted');
}

/** The process of one package. It runs one operation at a time; any protocol
 * error, timeout or exit ends it, and a later operation starts a new one. */
export class PluginBackend implements AsyncDisposable {
  private readonly reader = new FrameReader();
  private readonly frames: BackendMessage<ExactJsonValue>[] = [];
  private stderr = Buffer.alloc(0);
  private ended = false;
  private constructor(readonly data: PluginData, private readonly process: PipeProcess, private readonly input: PipeInput,
    private readonly directory: TemporaryDirectory, private readonly session: StagingSession) {}

  /** Copies the verified entry into a private directory before running it.
   * `environment` carries what the package's backend declared it needs, such
   * as its workspace directory and its credential secret. */
  static async start(catalog: RuntimePluginCatalog, data: PluginData, environment: ReadonlyMap<string, string> = new Map(), signal?: AbortSignal): Promise<PluginBackend> {
    const check = () => {if (signal?.aborted) throw new PluginDataError('plugin_backend_cancelled', '插件后台启动已取消。', 'notStarted');};
    check();
    if (data.backend === undefined) throw new PluginDataError('plugin_backend_missing', '插件包没有声明后台进程。', 'notStarted', {pluginId: data.pluginId});
    if (data.backendProtocol === 2) requireExactProtocol();
    if (process.platform === 'win32') throw new PluginDataError('plugin_backend_platform_unsupported', '此平台尚未支持插件后台进程。', 'notStarted');
    const bytes = (await catalog.resource(data.packageKey, data.backend)).bytes;
    const session = await forCatalog(catalog);
    let directory: TemporaryDirectory | undefined, backend: PluginBackend | undefined;
    try {
      check();
      directory = await TemporaryDirectory.create(session.path(), 'research-native-host-');
      await chmod(directory.path(), 0o700);
      const executable = path.join(directory.path(), 'plugin-backend'), file = await open(executable, 'wx', 0o600);
      try {await file.writeFile(bytes); await file.sync(); await file.chmod(0o500);} finally {await file.close();}
      if (digest(await readFile(executable)) !== digest(bytes)) throw new PluginDataError('plugin_backend_resource_changed', '插件后台程序的私有副本与已验证字节不一致。', 'notStarted');
      check();
      // Run `#!/usr/bin/env node` plugin backends with Core's own runtime so
      // packaged macOS `.app` launches (whose Finder PATH lacks `node`) do not
      // depend on an external Node installation.
      const nodeScript = isNodeShebang(bytes);
      const childEnvironment = new Map<string, string>();
      if (process.env.PATH !== undefined) childEnvironment.set('PATH', process.env.PATH);
      if (nodeScript && 'electron' in process.versions) childEnvironment.set('ELECTRON_RUN_AS_NODE', '1');
      for (const [key, value] of environment) childEnvironment.set(key, value);
      const [child, input] = PipeProcess.spawn({
        program: nodeScript ? process.execPath : executable,
        arguments: nodeScript ? [executable] : [],
        directory: directory.path(),
        environment: childEnvironment,
      });
      backend = new PluginBackend(data, child, input, directory, session);
      try {
        await backend.send({type: 'hello', protocolVersion: data.backendProtocol!, pluginId: data.pluginId, packageKey: data.packageKey}, signal);
        const ready = await backend.receive(Date.now() + START_MS, signal);
        if (ready.type !== 'ready' || ready.protocolVersion !== data.backendProtocol) throw backend.failure('plugin_backend_protocol_invalid', '插件后台进程没有按协议启动。');
        return backend;
      } catch (cause) {await backend[Symbol.asyncDispose](); throw cause;}
    } catch (cause) {
      // A started backend released its directory and session itself.
      if (backend === undefined) {
        try {await directory?.[Symbol.asyncDispose]();} finally {await session[Symbol.asyncDispose]();}
      }
      if (cause instanceof PluginDataError) throw cause;
      throw new PluginDataError('plugin_backend_start_failed', '插件后台进程无法启动。', 'notStarted', {pluginId: data.pluginId, packageKey: data.packageKey}, {cause});
    }
  }

  get usable(): boolean {return !this.ended && this.process.exit() === null;}

  failure(code: string, message: string): PluginDataError {
    const exit = this.process.exit();
    return new PluginDataError(code, message, 'notStarted', {pluginId: this.data.pluginId, packageKey: this.data.packageKey,
      ...(exit === null ? {} : {exitCode: exit.code ?? null, signal: exit.signal ?? null}),
      ...(this.stderr.length === 0 ? {} : {diagnostic: this.stderr.toString('utf8')})});
  }

  async send(message: HostMessage<ExactJsonValue>, signal?: AbortSignal): Promise<void> {
    const bytes = encodeFrame(message, this.data.backendProtocol!);
    try {for (let written = 0; written < bytes.length;) written += await this.input.write(bytes.subarray(written), signal);}
    catch (cause) {this.end(); throw this.failure('plugin_backend_exited', '插件后台进程已结束。');}
  }

  /** The next frame, or a failure once `deadline` passes or the process ends. */
  async receive(deadline: number, signal?: AbortSignal): Promise<BackendMessage<ExactJsonValue>> {
    while (this.frames.length === 0) {
      if (Date.now() > deadline) {this.end(); throw this.failure('plugin_backend_timeout', '插件后台进程未在期限内回复。');}
      const timeout = AbortSignal.timeout(Math.max(1, deadline - Date.now()));
      let chunk;
      try {chunk = await this.process.nextOutput(signal === undefined ? timeout : AbortSignal.any([signal, timeout]));}
      catch (cause) {
        if (signal?.aborted) {this.end(); throw this.failure('plugin_backend_cancelled', '插件操作已取消。');}
        if (timeout.aborted) continue;
        this.end(); throw this.failure('plugin_backend_output_failed', '无法读取插件后台进程的输出。');
      }
      if (chunk === null) {this.end(); throw this.failure('plugin_backend_exited', '插件后台进程已结束。');}
      if (chunk.stream === OutputStream.Stderr) {
        this.stderr = Buffer.concat([this.stderr, chunk.bytes]).subarray(-MAX_DIAGNOSTIC_BYTES);
        continue;
      }
      try {for (const frame of this.reader.push(chunk.bytes)) this.frames.push(decodeBackendMessage(frame, this.data.backendProtocol!));}
      catch (cause) {this.end(); throw this.failure('plugin_backend_protocol_invalid', cause instanceof Error ? cause.message : '插件后台进程的回复不符合协议。');}
    }
    return this.frames.shift()!;
  }

  /** Stops the process; the next operation starts a new one. */
  end(): void {
    if (this.ended) return;
    this.ended = true; this.input.close();
    try {this.process.terminate();} catch {/* Already gone. */}
  }

  async shutdown(): Promise<void> {
    if (!this.ended) {
      try {await this.send({type: 'shutdown'});} catch {/* Ended below. */}
      this.input.close();
      const deadline = Date.now() + SHUTDOWN_MS;
      while (this.process.exit() === null && Date.now() < deadline) {
        try {if (await this.process.nextOutput(AbortSignal.timeout(Math.max(1, deadline - Date.now()))) === null) break;} catch {break;}
      }
      this.end();
    }
    await this[Symbol.asyncDispose]();
  }

  async [Symbol.asyncDispose](): Promise<void> {
    this.end();
    try {await this.process[Symbol.asyncDispose]();}
    finally {
      try {await this.directory[Symbol.asyncDispose]();} finally {await this.session[Symbol.asyncDispose]();}
    }
  }
}
