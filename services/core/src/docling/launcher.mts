import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { dirname, join } from 'node:path';
import { DoclingError } from './error.mts';
import { prepareExecutable } from './executable.mts';
import { FileLock } from './file-lock.mts';
import type { DoclingSettings } from './model.mts';
import { readFile, stat } from 'node:fs/promises';
export { createPrivateDirectory } from './private-directory.mts';
export const STARTUP_TIMEOUT_MS = 90_000;

export async function acquireStartLock(path: string): Promise<FileLock> {
  try { return await FileLock.acquire(path, 'exclusive'); }
  catch (cause) { throw new DoclingError('Start', `Docling 启动锁任务失败：${String(cause)}`, { cause }); }
}
export async function spawnDaemon(settings: DoclingSettings, daemonScriptPath: string, registryPath: string,
  tokenPath: string, serviceDirectory: string, modelDirectory: string, serviceRoot: string): Promise<ChildProcess> {
  const executable = await prepareExecutable(daemonScriptPath, serviceRoot);
  const trayExecutable = process.platform === 'darwin' && process.versions.electron !== undefined
    ? await prepareTrayExecutable(daemonScriptPath, serviceRoot) : undefined;
  const child = spawn(process.execPath, [executable, '--model-directory', modelDirectory, '--registry-path', registryPath,
    '--token-path', tokenPath, '--default-port', String(settings.defaultPort), '--fallback-start-port', String(settings.fallbackStartPort),
    '--fallback-end-port', String(settings.fallbackEndPort), '--idle-shutdown-ms', String(settings.idleShutdownMs)],
  { cwd: serviceDirectory, env: configureModelEnvironment(process.env, modelDirectory), stdio: 'ignore', detached: true });
  await new Promise<void>((resolve, reject) => {
    child.once('spawn', resolve);
    child.once('error', cause => reject(new DoclingError('Start', `无法启动 TypeScript Docling：${cause.message}`, { cause })));
  });
  child.unref(); // Closing this App must not stop other clients' shared service.
  if (trayExecutable !== undefined && process.platform === 'darwin' && process.versions.electron !== undefined) {
    void spawnTrayHelper(trayExecutable, registryPath, tokenPath, daemonScriptPath);
  }
  return child;
}

async function prepareTrayExecutable(daemonScriptPath: string, serviceRoot: string): Promise<string | undefined> {
  const source = join(dirname(daemonScriptPath), 'entry', 'tray-helper.mjs');
  try { await stat(source); return await prepareExecutable(source, serviceRoot); }
  catch (cause) {
    if (cause && typeof cause === 'object' && 'code' in cause && cause.code === 'ENOENT') return undefined;
    throw cause;
  }
}

async function spawnTrayHelper(helper: string, registry: string, token: string, daemonScriptPath: string): Promise<void> {
  const icon = join(dirname(daemonScriptPath), 'assets', 'menu-bar-logo.png');
  // Re-enter the desktop app's main entry in GUI mode. This works for both
  // the development Electron binary (which needs the generation as its app
  // path) and a packaged binary (which already owns its resource app path).
  const application = process.env.RA_DESKTOP_DEVELOPMENT_GENERATION ?? join(dirname(daemonScriptPath), '..');
  const arguments_ = [application, '--docling-tray-helper', '--registry-path', registry, '--token-path', token];
  try { if (await stat(icon).then(() => true, () => false)) arguments_.push('--icon-path', icon); }
  catch { /* An empty nativeImage remains usable when a package omits the optional asset. */ }
  const environment: NodeJS.ProcessEnv = {...process.env};
  delete environment.ELECTRON_RUN_AS_NODE;
  delete environment.RESEARCH_ASSISTANT_DOCLING_HEADLESS;
  const helperProcess = spawn(process.execPath, arguments_, {
    cwd: dirname(helper), env: environment, stdio: 'ignore', detached: true,
  });
  helperProcess.once('error', cause => console.error(`Docling tray helper unavailable: ${cause.message}`));
  helperProcess.unref();
}
export function configureModelEnvironment(inherited: NodeJS.ProcessEnv, modelDirectory: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(inherited)) if (!key.startsWith('DOCLING_') && !key.startsWith('ORT_')) env[key] = value;
  return { ...env, DOCLING_RS_FP32: '1', DOCLING_RS_MODELS_DIR: modelDirectory, DOCLING_RS_EP: 'cpu', DOCLING_RS_PDF_WORKERS: '2',
    DOCLING_LAYOUT_ONNX: join(modelDirectory, 'layout_heron.onnx'), DOCLING_OCR_REC_ONNX: join(modelDirectory, 'ocr_rec_v6.onnx'),
    DOCLING_OCR_DICT: join(modelDirectory, 'ocr_rec_v6_dict.txt'), DOCLING_TABLEFORMER_ENCODER: join(modelDirectory, 'tableformer/encoder.onnx'),
    DOCLING_TABLEFORMER_DECODER: join(modelDirectory, 'tableformer/decoder.onnx'), DOCLING_TABLEFORMER_BBOX: join(modelDirectory, 'tableformer/bbox.onnx'),
    // Core runs inside Electron in the desktop app. Reuse that bundled binary
    // as a Node child instead of letting Electron parse the Docling module as
    // an application entrypoint. The daemon is a backend process; its macOS
    // tray belongs to the desktop shell, so keep this child headless.
    ...(process.versions.electron === undefined ? {} : {
      ELECTRON_RUN_AS_NODE: '1', RESEARCH_ASSISTANT_DOCLING_HEADLESS: '1',
    }), };
}
export async function cleanupFailedStart(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const finished = new Promise<void>(resolve => { child.once('exit', () => resolve()); child.once('error', () => resolve()); });
  child.kill('SIGKILL');
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { await Promise.race([finished, new Promise<void>(resolve => { timer = setTimeout(resolve, 3000); })]); }
  finally { if (timer) clearTimeout(timer); }
}
export async function recordedPidIsAlive(path: string): Promise<boolean> {
  try {
    const value: unknown = JSON.parse(await readFile(path, 'utf8'));
    const pid = value && typeof value === 'object' && 'pid' in value ? value.pid : null;
    return typeof pid === 'number' && Number.isInteger(pid) && pid >= 0 && pid <= 0xffff_ffff && processIsAlive(pid);
  } catch { return false; }
}
export function processIsAlive(pid: number): boolean {
  if (process.platform === 'win32') return true; // Original non-Unix conservative discovery rule.
  if (pid === 0 || pid > 0x7fff_ffff) return false;
  try { process.kill(pid, 0); return true; }
  catch (cause) { return !!cause && typeof cause === 'object' && 'code' in cause && cause.code === 'EPERM'; }
}
