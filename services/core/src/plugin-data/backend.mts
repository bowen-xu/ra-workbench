import {chmod, lstat, mkdir, open, readFile, realpath, rename, unlink} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {decodeBackendMessage, encodeFrame, FrameReader, type BackendMessage, type ExactJsonValue, type HostMessage}
  from '@research-assistant/workbench-backend-sdk/plugin-backend';
import {OutputStream, PipeProcess, type PipeInput} from '../agent/process.mts';
import {
  resolvePluginBackendMode,
  WorkerBackendTransport,
  type BackendTransport,
} from './plugin-backend-worker-host.mts';
import type {RuntimePluginCatalog} from '../runtime-plugins/index.mts';
import {digest} from '../runtime-plugins/files.mts';
import {forCatalog, TemporaryDirectory, type StagingSession} from '../runtime-plugins/native/staging.mts';
import type {PluginData} from './declaration.mts';
import {PluginDataError} from './errors.mts';
import {BACKEND_DIRECTORY_PREFIX, BackendStagingOwner} from '../runtime-plugins/native/staging-backend.mts';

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

/**
 * Stages a content-addressed read-only copy of a verified Node plugin backend
 * under `<managedRoot>/backend-cache/<packageKey>/<sha256>/plugin-backend` so
 * repeat launches avoid writing/fsyncing 1-2 MiB scripts and hit Node's
 * `NODE_COMPILE_CACHE` consistently across restarts.
 */
class ProcessBackendTransport implements BackendTransport {
  constructor(private readonly child: PipeProcess, private readonly input: PipeInput) {}
  write(bytes: Uint8Array, signal?: AbortSignal): Promise<number> {return this.input.write(bytes, signal);}
  closeInput(): void {this.input.close();}
  nextOutput(signal?: AbortSignal) {return this.child.nextOutput(signal);}
  exit() {return this.child.exit();}
  terminate(): void {this.input.close(); this.child.terminate();}
  [Symbol.asyncDispose](): Promise<void> {this.input.close(); return this.child[Symbol.asyncDispose]();}
}

async function stageCachedNodeBackend(managedRoot: string, packageKey: string, bytes: Uint8Array, expectedDigest: string, filename: string): Promise<string> {
  const cacheRoot = path.join(managedRoot, 'backend-cache');
  const packageDir = path.join(cacheRoot, packageKey);
  const versionDir = path.join(packageDir, expectedDigest);
  await mkdir(versionDir, {recursive: true, mode: 0o700});
  const canonicalRoot = await realpath(cacheRoot);
  const canonicalVersion = await realpath(versionDir);
  if (!canonicalVersion.startsWith(canonicalRoot + path.sep)) {
    throw new PluginDataError('plugin_backend_resource_changed', '插件后台缓存目录超出受控路径。', 'notStarted');
  }
  const executable = path.join(canonicalVersion, filename);
  const uid = process.geteuid?.();
  try {
    const existingStat = await lstat(executable);
    if (existingStat.isFile() && !existingStat.isSymbolicLink()
      && (uid === undefined || existingStat.uid === uid)
      && (existingStat.mode & 0o777) === 0o500
      && existingStat.size === bytes.byteLength
      && digest(await readFile(executable)) === expectedDigest) {
      return executable;
    }
  } catch {
    // Missing or unreadable cache entry; populate atomically below.
  }
  const temporary = path.join(canonicalVersion, `.plugin-backend-${randomUUID()}.tmp`);
  const file = await open(temporary, 'wx', 0o600);
  try {
    await file.writeFile(bytes);
    await file.sync();
    await file.chmod(0o500);
  } catch (cause) {
    await file.close().catch(() => undefined);
    await unlink(temporary).catch(() => undefined);
    throw cause;
  }
  await file.close();
  try {
    await rename(temporary, executable);
  } catch (cause) {
    await unlink(temporary).catch(() => undefined);
    throw cause;
  }
  if (digest(await readFile(executable)) !== expectedDigest) {
    throw new PluginDataError('plugin_backend_resource_changed', '插件后台程序的私有副本与已验证字节不一致。', 'notStarted');
  }
  return executable;
}

/** The process of one package. It runs one operation at a time; a protocol
 * error, timeout or exit ends it. Replacement requires confirmed closure. */
export class PluginBackend implements AsyncDisposable {
  private readonly reader = new FrameReader();
  private readonly frames: BackendMessage<ExactJsonValue>[] = [];
  private stderr = Buffer.alloc(0);
  private ended = false;
  private ready = false;
  private spawnAttempted = false;
  private transport: BackendTransport | undefined;
  private disposed = false;
  private disposing: Promise<void> | undefined;
  private constructor(readonly data: PluginData, private readonly directory: TemporaryDirectory,
    private readonly session: StagingSession, private readonly stagingOwner: BackendStagingOwner) {}

  /** Copies the verified entry into a private directory before running it.
   * `environment` carries what the package's backend declared it needs, such
   * as its workspace directory and its credential secret. */
  static async start(catalog: RuntimePluginCatalog, data: PluginData, environment: ReadonlyMap<string, string> = new Map(), signal?: AbortSignal,
    onCreated?: (owner: PluginBackend) => void): Promise<PluginBackend> {
    const check = () => {if (signal?.aborted) throw new PluginDataError('plugin_backend_cancelled', '插件后台启动已取消。', 'notStarted');};
    check();
    if (data.backend === undefined) throw new PluginDataError('plugin_backend_missing', '插件包没有声明后台进程。', 'notStarted', {pluginId: data.pluginId});
    if (data.backendProtocol === 2) requireExactProtocol();
    if (process.platform === 'win32') throw new PluginDataError('plugin_backend_platform_unsupported', '此平台尚未支持插件后台进程。', 'notStarted');
    const bytes = (await catalog.resource(data.packageKey, data.backend)).bytes;
    const expectedDigest = digest(bytes);
    const nodeScript = isNodeShebang(bytes);
    let session: StagingSession | undefined, directory: TemporaryDirectory | undefined, backend: PluginBackend | undefined, stagingOwner: BackendStagingOwner | undefined;
    try {
      check();
      session = await forCatalog(catalog);
      check();
      directory = await TemporaryDirectory.create(session.path(), BACKEND_DIRECTORY_PREFIX);
      await chmod(directory.path(), 0o700);
      const managedRoot = catalog.shared.management?.root;
      const isEsmNodeBackend = nodeScript && data.backend.endsWith('.mjs');
      const stagedFilename = isEsmNodeBackend ? 'plugin-backend.mjs' : 'plugin-backend';
      let executable: string;
      if (nodeScript && managedRoot !== undefined) {
        executable = await stageCachedNodeBackend(managedRoot, data.packageKey, bytes, expectedDigest, stagedFilename);
      } else {
        executable = path.join(directory.path(), stagedFilename);
        const file = await open(executable, 'wx', 0o600);
        try {await file.writeFile(bytes); await file.sync(); await file.chmod(0o500);} finally {await file.close();}
        if (digest(await readFile(executable)) !== expectedDigest) throw new PluginDataError('plugin_backend_resource_changed', '插件后台程序的私有副本与已验证字节不一致。', 'notStarted');
      }
      check();
      // Run `#!/usr/bin/env node` plugin backends with Core's own runtime so
      // packaged macOS `.app` launches (whose Finder PATH lacks `node`) do not
      // depend on an external Node installation.
      const childEnvironment = new Map<string, string>();
      if (process.env.PATH !== undefined) childEnvironment.set('PATH', process.env.PATH);
      if (nodeScript && 'electron' in process.versions) childEnvironment.set('ELECTRON_RUN_AS_NODE', '1');
      if (nodeScript && process.env.NODE_COMPILE_CACHE !== undefined && process.env.NODE_COMPILE_CACHE.length > 0) {
        childEnvironment.set('NODE_COMPILE_CACHE', process.env.NODE_COMPILE_CACHE);
      }
      const packageDir = await catalog.packageDirectory(data.packageKey);
      if (packageDir !== null) {
        childEnvironment.set('RA_PLUGIN_PACKAGE_DIR', packageDir);
      }
      for (const [key, value] of environment) childEnvironment.set(key, value);
      const useWorkerHost = isEsmNodeBackend && resolvePluginBackendMode() === 'worker';
      stagingOwner = await BackendStagingOwner.create(directory.path());
      check();
      backend = new PluginBackend(data, directory, session, stagingOwner);
      try {
        // The existing slot owns startup cleanup even before hello/ready. A
        // rejected start must not lose a child whose close also failed.
        onCreated?.(backend); check(); backend.spawnAttempted = true;
        if (useWorkerHost) {
          backend.transport = await WorkerBackendTransport.launch(executable, childEnvironment, signal);
          await stagingOwner.markRunning(process.pid);
        } else {
          const [child, input] = PipeProcess.spawn({
            program: nodeScript ? process.execPath : executable,
            arguments: nodeScript ? [executable] : [],
            directory: directory.path(),
            environment: childEnvironment,
          });
          backend.transport = new ProcessBackendTransport(child, input);
          await stagingOwner.markRunning(child.processId());
        }
        await backend.send({type: 'hello', protocolVersion: data.backendProtocol!, pluginId: data.pluginId, packageKey: data.packageKey}, signal);
        const ready = await backend.receive(Date.now() + START_MS, signal);
        if (ready.type !== 'ready' || ready.protocolVersion !== data.backendProtocol) throw backend.failure('plugin_backend_protocol_invalid', '插件后台进程没有按协议启动。');
        backend.ready = true;
        return backend;
      } catch (cause) {await backend[Symbol.asyncDispose](); throw cause;}
    } catch (cause) {
      // Once constructed, the backend retains ownership until close confirms
      // release. This branch only cleans up failures before possible spawn.
      if (backend === undefined) {
        await stagingOwner?.detach().catch(() => undefined);
        try {await directory?.[Symbol.asyncDispose]();} finally {await session?.[Symbol.asyncDispose]();}
      }
      if (cause instanceof PluginDataError) throw cause;
      const rawCode = typeof cause === 'object' && cause !== null && 'code' in cause && typeof cause.code === 'string' ? cause.code : undefined;
      const causeCode = rawCode !== undefined && /^[A-Za-z0-9_.-]{1,64}$/u.test(rawCode) ? rawCode : undefined;
      throw new PluginDataError(
        'plugin_backend_start_failed',
        causeCode !== undefined ? `插件后台进程无法启动（${causeCode}）。` : '插件后台进程无法启动。',
        'notStarted',
        {pluginId: data.pluginId, packageKey: data.packageKey, ...(causeCode === undefined ? {} : {causeCode})},
        {cause},
      );
    }
  }

  get usable(): boolean {return this.ready && !this.ended && this.disposing === undefined && this.transport?.exit() === null;}

  failure(code: string, message: string): PluginDataError {
    const exit = this.transport?.exit() ?? null;
    return new PluginDataError(code, message, 'notStarted', {pluginId: this.data.pluginId, packageKey: this.data.packageKey,
      ...(exit === null ? {} : {exitCode: exit.code ?? null, signal: exit.signal ?? null}),
      ...(this.stderr.length === 0 ? {} : {diagnostic: this.stderr.toString('utf8')})});
  }

  async send(message: HostMessage<ExactJsonValue>, signal?: AbortSignal): Promise<void> {
    const transport = this.transport;
    if (transport === undefined) throw this.unsettledSpawn();
    const bytes = encodeFrame(message, this.data.backendProtocol!);
    try {for (let written = 0; written < bytes.length;) written += await transport.write(bytes.subarray(written), signal);}
    catch (cause) {this.end(); throw this.failure('plugin_backend_exited', '插件后台进程已结束。');}
  }

  /** The next frame, or a failure once `deadline` passes or the process ends. */
  async receive(deadline: number, signal?: AbortSignal): Promise<BackendMessage<ExactJsonValue>> {
    const transport = this.transport;
    if (transport === undefined) throw this.unsettledSpawn();
    while (this.frames.length === 0) {
      if (Date.now() > deadline) {this.end(); throw this.failure('plugin_backend_timeout', '插件后台进程未在期限内回复。');}
      const timeout = AbortSignal.timeout(Math.max(1, deadline - Date.now()));
      let chunk;
      try {chunk = await transport.nextOutput(signal === undefined ? timeout : AbortSignal.any([signal, timeout]));}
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

  /** Requests termination; replacement still requires confirmed closure. */
  end(): void {
    if (this.ended) return;
    this.ended = true; this.transport?.closeInput();
    try {this.transport?.terminate();} catch {/* Closure must still be confirmed by dispose. */}
  }

  async shutdown(): Promise<void> {
    if (!this.ended) {
      try {await this.send({type: 'shutdown'});} catch {/* Ended below. */}
      this.transport?.closeInput();
      const deadline = Date.now() + SHUTDOWN_MS;
      while (this.transport?.exit() === null && Date.now() < deadline) {
        try {if (await this.transport.nextOutput(AbortSignal.timeout(Math.max(1, deadline - Date.now()))) === null) break;} catch {break;}
      }
      this.end();
    }
    await this[Symbol.asyncDispose]();
  }

  [Symbol.asyncDispose](): Promise<void> {
    if (this.disposed) return Promise.resolve();
    if (this.disposing !== undefined) return this.disposing;
    const closing = Promise.resolve().then(() => this.dispose()); this.disposing = closing;
    void closing.catch(() => {if (this.disposing === closing) this.disposing = undefined;});
    return closing;
  }

  private async dispose(): Promise<void> {
    this.end();
    // A failed close is not proof that the child or its group has stopped.
    // Keep the directory and retained session lock. Lower owners cache close
    // failures, so another close may still fail and require manual handling.
    if (this.transport === undefined && this.spawnAttempted) throw this.unsettledSpawn();
    await this.transport?.[Symbol.asyncDispose]();
    await this.stagingOwner.markClosed();
    try {await this.directory[Symbol.asyncDispose]();} finally {await this.session[Symbol.asyncDispose]();}
    this.disposed = true;
  }

  private unsettledSpawn(): PluginDataError {
    return new PluginDataError('plugin_backend_start_unsettled', '插件后台启动结果未确认，暂存目录和所有权已保留。', 'notStarted',
      {pluginId: this.data.pluginId, packageKey: this.data.packageKey, phase: 'spawn'});
  }
}
