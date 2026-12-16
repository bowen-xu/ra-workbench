import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { join } from 'node:path';
import { DoclingError } from './error.mts';
import { prepareExecutable } from './executable.mts';
import { FileLock } from './file-lock.mts';
import type { DoclingSettings } from './model.mts';
import { readFile } from 'node:fs/promises';
export { createPrivateDirectory } from './private-directory.mts';
export const STARTUP_TIMEOUT_MS = 90_000;

export async function acquireStartLock(path: string): Promise<FileLock> {
  try { return await FileLock.acquire(path, 'exclusive'); }
  catch (cause) { throw new DoclingError('Start', `Docling 启动锁任务失败：${String(cause)}`, { cause }); }
}
export async function spawnDaemon(settings: DoclingSettings, daemonScriptPath: string, registryPath: string,
  tokenPath: string, serviceDirectory: string, modelDirectory: string, serviceRoot: string): Promise<ChildProcess> {
  const executable = await prepareExecutable(daemonScriptPath, serviceRoot);
  const child = spawn(executable, ['--model-directory', modelDirectory, '--registry-path', registryPath,
    '--token-path', tokenPath, '--page-cache-directory', join(serviceRoot, 'page-cache'),
    '--default-port', String(settings.defaultPort), '--fallback-start-port', String(settings.fallbackStartPort),
    '--fallback-end-port', String(settings.fallbackEndPort), '--idle-shutdown-ms', String(settings.idleShutdownMs)],
  { cwd: serviceDirectory, env: configureModelEnvironment(process.env, modelDirectory), stdio: ['ignore', 'ignore', 'pipe'], detached: true });
  child.stderr?.setEncoding('utf8');
  child.stderr?.on('data', chunk => console.error(`[docling-daemon] ${String(chunk).trimEnd()}`));
  await new Promise<void>((resolve, reject) => {
    child.once('spawn', resolve);
    child.once('error', cause => reject(new DoclingError('Start', `无法启动 Rust Docling daemon：${cause.message}`, { cause })));
  });
  child.unref(); // Closing this App must not stop other clients' shared service.
  return child;
}
export function configureModelEnvironment(inherited: NodeJS.ProcessEnv, modelDirectory: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(inherited)) if (!key.startsWith('DOCLING_') && !key.startsWith('ORT_')) env[key] = value;
  return { ...env, DOCLING_RS_FP32: '1', DOCLING_RS_MODELS_DIR: modelDirectory, DOCLING_RS_EP: 'cpu', DOCLING_RS_PDF_WORKERS: '2',
    DOCLING_LAYOUT_ONNX: join(modelDirectory, 'layout_heron.onnx'), DOCLING_OCR_REC_ONNX: join(modelDirectory, 'ocr_rec_v6.onnx'),
    DOCLING_OCR_DICT: join(modelDirectory, 'ocr_rec_v6_dict.txt'), DOCLING_TABLEFORMER_ENCODER: join(modelDirectory, 'tableformer/encoder.onnx'),
    DOCLING_TABLEFORMER_DECODER: join(modelDirectory, 'tableformer/decoder.onnx'), DOCLING_TABLEFORMER_BBOX: join(modelDirectory, 'tableformer/bbox.onnx'),
  };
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
