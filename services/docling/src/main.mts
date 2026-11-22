/** Original daemon owner with concrete preflight and engine-factory bindings. */
import { randomUUID } from 'node:crypto';
import { chmod, mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Server } from 'node:http';
import { ServiceControl } from './control.mts';
import { Lifecycle } from './lifecycle.mts';
import { createDoclingServer } from './service.mts';
import type { ConversionPipeline } from './service.mts';
import { PROTOCOL_VERSION, PARSER_REVISION, SERVICE_REVISION, SOURCE_ENGINE_VERSION,
  executionIdentity, readManifest, verifyModelResources } from './model-resources.mts';
import type { ModelManifest } from './model-resources.mts';
import { createApplicationPatches } from './patches/index.mts';
import type { ApplicationPatches } from './patches/index.mts';
import {decodeJsonValue, encodeCanonicalJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {acquireOwnedFileLock} from '@research-assistant/node-runtime/file-lock';

export interface DaemonEnginePorts {
  /** Shared OS file lock, held through verification, sessions and shutdown. */
  acquireModelUsage(path: string): Promise<{ close(): Promise<void> }>;
  preloadOnnx(path: string): Promise<void>;
  /** Original Pipeline::new().ocr_engine(PpOcr).ocr_scale(3).warm_up(). */
  loadPipeline(modelDirectory: string, manifest: ModelManifest,
    config: { ocrEngine: 'ppocr'; ocrScale: 3; precision: 'fp32'; executionProvider: 'cpu'; applicationPatches: ApplicationPatches }): Promise<ConversionPipeline & { close(): Promise<void> }>;
  output(message: string): void;
}
/** Concrete production ports for the original daemon preflight and engine.
 * No model download, alternate parser, or application data owner is introduced. */
export function createDaemonEnginePorts(): DaemonEnginePorts {
  return {
    async acquireModelUsage(path) {
      const file = await acquireOwnedFileLock(open(path, 'a+', 0o666), 'shared', false);
      return {close: () => file.close()};
    },
    async preloadOnnx(path) {
      const {runtime} = await import('./inference-runtime.mts');
      const session = await runtime.InferenceSession.create(path, {executionProviders: ['cpu'], intraOpNumThreads: 1, interOpNumThreads: 1, logSeverityLevel: 3});
      await session.release();
    },
    async loadPipeline(directory, manifest, config) {
      const {createOriginalPipelineFactory, loadOriginalPipeline} = await import('./engine-adapter.mts');
      return loadOriginalPipeline(createOriginalPipelineFactory(manifest), directory, config);
    },
    output(message) {console.log(message);},
  };
}
export async function privateWrite(path: string, bytes: Uint8Array): Promise<void> {
  const parent = dirname(path); await mkdir(parent, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') await chmod(parent, 0o700);
  const temporary = join(parent, `.docling-${randomUUID()}`), file = await open(temporary, 'wx', 0o600);
  try {
    try { await file.writeFile(bytes); await file.sync(); }
    finally { await file.close(); }
    await rename(temporary, path);
  } finally {
    // NamedTempFile's original drop also removes a failed write/sync; cleanup must not replace its cause.
    await rm(temporary, { force: true }).catch(() => undefined);
  }
}
export async function bind(server: Server, defaultPort: number, start: number, end: number): Promise<number> {
  const ports = function* () { yield defaultPort; for (let port = start; port <= end; port++) yield port; yield 0; };
  for (const port of ports()) {
    try {
      await new Promise<void>((resolve, reject) => {
        const error = (cause: Error): void => { server.off('listening', listening); reject(cause); };
        const listening = (): void => { server.off('error', error); resolve(); };
        server.once('error', error); server.once('listening', listening); server.listen(port, '127.0.0.1');
      });
      const address = server.address(); if (address && typeof address !== 'string') return address.port;
    } catch { /* Original bind tries every configured loopback port and finally ephemeral. */ }
  }
  throw new Error('no loopback port');
}
function argumentsMap(arguments_: readonly string[]): Map<string, string> {
  const args = new Map<string, string>();
  for (let index = 0; index + 1 < arguments_.length; index += 2) {
    const key = arguments_[index], value = arguments_[index + 1]; if (key !== undefined && value !== undefined) args.set(key, value);
  }
  return args;
}
function required(args: Map<string, string>, key: string): string { const value = args.get(key); if (value === undefined) throw new Error('missing daemon argument'); return value; }
function unsigned(args: Map<string, string>, key: string, max = Number.MAX_SAFE_INTEGER): number {
  const value = required(args, key); const parsed = Number(value);
  if (!/^\+?\d+$/.test(value) || !Number.isSafeInteger(parsed) || parsed < 0 || parsed > max) throw new Error(`invalid daemon argument ${key}`);
  return parsed;
}
function unsigned64(args: Map<string, string>, key: string): bigint {
  const value = required(args, key);
  if (!/^\+?\d+$/.test(value)) throw new Error(`invalid daemon argument ${key}`);
  const parsed = BigInt(value);
  if (parsed > 18446744073709551615n) throw new Error(`invalid daemon argument ${key}`);
  return parsed;
}
export async function runRuntime(arguments_: readonly string[], control: ServiceControl, ports: DaemonEnginePorts): Promise<void> {
  if (arguments_.length === 1 && arguments_[0] === '--version') {
    ports.output(`research-docling-daemon ${SOURCE_ENGINE_VERSION} fp32 protocol=${PROTOCOL_VERSION} parser=${PARSER_REVISION} service=${SERVICE_REVISION}`); return;
  }
  const args = argumentsMap(arguments_), models = required(args, '--model-directory');
  const usage = await ports.acquireModelUsage(join(dirname(models), 'usage.lock'));
  try {
    const manifest = await readManifest(join(models, 'manifest.json')); await verifyModelResources(models, manifest);
    // Upstream degraded operation is not admitted. Every declared ONNX must load.
    for (const file of manifest.files) {
      if (control.stopping()) return;
      if (file.path.endsWith('.onnx')) await ports.preloadOnnx(join(models, file.path));
    }
    if (process.env.DOCLING_RS_FP32 !== '1') throw new Error('FP32 mode is required');
    const pipeline = await ports.loadPipeline(models, manifest, { ocrEngine: 'ppocr', ocrScale: 3, precision: 'fp32', executionProvider: 'cpu', applicationPatches: createApplicationPatches() });
    try {
      if (args.has('--validate-models') || control.stopping()) return;
      const registry = required(args, '--registry-path'), tokenPath = required(args, '--token-path');
      const idleMs = unsigned64(args, '--idle-shutdown-ms'); const lifecycle = new Lifecycle(idleMs, control);
      const state = { token: randomUUID().replaceAll('-', '') + randomUUID().replaceAll('-', ''), instance: randomUUID(), model: manifest, lifecycle, pipeline };
      const service = createDoclingServer(state);
      const port = await bind(service.server, unsigned(args, '--default-port', 0xffff), unsigned(args, '--fallback-start-port', 0xffff), unsigned(args, '--fallback-end-port', 0xffff));
      control.update({ ready: true, stopping: false, clients: 0, requests: 0, port });
      await privateWrite(tokenPath, Buffer.from(state.token));
      await privateWrite(registry, encodeCanonicalJsonValue({ schemaVersion: 1n, protocolVersion: BigInt(PROTOCOL_VERSION),
        serviceInstanceId: state.instance, state: 'ready', httpBaseUrl: `http://127.0.0.1:${port}`,
        websocketUrl: `ws://127.0.0.1:${port}/local-service/v1/lease`, pid: BigInt(process.pid),
        startedAt: Math.floor(Date.now() / 1000).toString(), wrapperVersion: '2', doclingServeVersion: SOURCE_ENGINE_VERSION,
        heartbeatIntervalMs: 10_000n, leaseTimeoutMs: 30_000n, idleShutdownMs: idleMs, modelIdentity: executionIdentity(manifest), precision: 'fp32' }));
      const interrupt = (): void => { control.requestStop(); }; process.on('SIGINT', interrupt);
      try {
        await new Promise<void>(resolve => {
          let timer: ReturnType<typeof setTimeout>;
          const tick = (): void => {
            lifecycle.snapshot(); lifecycle.publishStatus();
            if (lifecycle.tick()) { control.signal.removeEventListener('abort', stopped); resolve(); return; }
            timer = setTimeout(tick, control.stopping() ? 100 : 1000);
          };
          const stopped = (): void => { clearTimeout(timer); tick(); };
          control.signal.addEventListener('abort', stopped, { once: true }); tick();
        });
        await service.close();
      } finally {
        process.off('SIGINT', interrupt);
        // An older process never removes a newer process's discovery state.
        const current: unknown = await readFile(registry).then(value => decodeJsonValue(value)).catch(() => null);
        if (current && typeof current === 'object' && 'serviceInstanceId' in current && current.serviceInstanceId === state.instance) {
          await rm(registry, { force: true }); await rm(tokenPath, { force: true });
        }
      }
    } finally { await pipeline.close(); }
  } finally { await usage.close(); }
}
export async function runDaemonMain(arguments_: readonly string[], ports: DaemonEnginePorts): Promise<void> {
  const control = new ServiceControl();
  const cli = arguments_.includes('--version') || arguments_.includes('--validate-models');
  const headless = arguments_.includes('--headless') || process.env.RESEARCH_ASSISTANT_DOCLING_HEADLESS === '1';
  if (process.platform === 'darwin' && !cli && !headless) {
    const { run } = await import('./tray.mts'); await run(control, () => runRuntime(arguments_, control, ports));
  } else await runRuntime(arguments_, control, ports);
}
if (import.meta.main) {
  try {await runDaemonMain(process.argv.slice(2), createDaemonEnginePorts());}
  catch (cause) {console.error(cause); process.exitCode = 1;}
}
