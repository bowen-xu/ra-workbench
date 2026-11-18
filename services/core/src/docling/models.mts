/** Independent immutable model bundles; only a fully verified bundle becomes active. */
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { decodeModelManifest, ModelManifestSerde, modelDirectoryName, modelIdentity, verifyModelResources } from '@research-assistant/docling-service/model-resources';
import type { ModelManifest } from '@research-assistant/docling-service/model-resources';
import { DoclingError } from './error.mts';
import { prepareExecutable } from './executable.mts';
import { configureModelEnvironment } from './launcher.mts';
import { FileLock } from './file-lock.mts';
import { modelRequest } from './model-client.mts';
import { beginRemoval, removeModels, storageReport } from './models/storage.mts';
export type { ModelStorageReport } from './models/storage.mts';

export interface ModelStatus {
  state: string; installedVersion: string | null; availableVersion: string | null;
  installedIdentity: string | null; availableIdentity: string | null;
  downloadedBytes: bigint; totalBytes: bigint; lastError: string | null;
}
export function initialModelStatus(): ModelStatus {
  return { state: 'not_installed', installedVersion: null, availableVersion: null, installedIdentity: null,
    availableIdentity: null, downloadedBytes: 0n, totalBytes: 0n, lastError: null };
}
export class ModelResources {
  private progress = initialModelStatus();
  constructor(readonly root: string, private readonly validator?: string) {}
  static native(root: string, binary: string): ModelResources { return new ModelResources(root, binary); }
  async current(): Promise<readonly [ModelManifest, string]> {
    let bytes: Buffer;
    try { bytes = await readFile(join(this.root, 'active.json')); }
    catch (cause) { throw new DoclingError('Models', '尚未安装模型，请在设置中下载 FP32 模型', { cause }); }
    const manifest = manifestFromBytes(bytes);
    const directory = join(this.root, modelDirectoryName(manifest));
    const installed = manifestFromBytes(await readFile(join(directory, 'manifest.json')));
    if (modelIdentity(installed) !== modelIdentity(manifest)) throw new DoclingError('Models', '模型包身份不一致，请重新下载');
    return [manifest, directory];
  }
  async status(): Promise<ModelStatus> {
    const status = { ...this.progress };
    try {
      const [manifest] = await this.current();
      status.installedVersion = manifest.version; status.installedIdentity = modelIdentity(manifest);
      if (status.state === 'not_installed') status.state = 'ready';
    } catch (cause) {
      // Like the original optional current() observation, not-installed status is
      // retained; install/check are the operations that surface model errors.
      if (!(cause instanceof Error)) throw cause;
    }
    return status;
  }
  update(action: (state: ModelStatus) => void): void { action(this.progress); }
  reset(): void { this.progress = initialModelStatus(); }
  async check(url: string): Promise<ModelStatus> {
    const manifest = await fetchManifest(url); const identity = modelIdentity(manifest);
    this.update(state => { state.availableVersion = manifest.version; state.availableIdentity = identity; state.lastError = null; });
    return this.status();
  }
  async install(url: string): Promise<ModelStatus> {
    await mkdir(this.root, { recursive: true });
    let lock: FileLock;
    try { lock = await FileLock.acquire(join(this.root, 'download.lock'), 'exclusive', true); }
    catch (cause) { throw new DoclingError('Models', '另一个客户端正在下载模型', { cause }); }
    this.update(state => { state.state = 'downloading'; state.lastError = null; state.downloadedBytes = 0n; state.totalBytes = 0n; });
    try {
      await this.installInner(url); this.update(state => { state.state = 'ready'; }); return this.status();
    } catch (cause) {
      const error = cause instanceof DoclingError ? cause : new DoclingError('File', String(cause), { cause });
      this.update(state => { state.state = 'failed'; state.lastError = error.message; }); throw error;
    } finally { await lock.close(); }
  }
  private async installInner(url: string): Promise<void> {
    const manifest = await fetchManifest(url); const identity = modelIdentity(manifest); const name = modelDirectoryName(manifest);
    this.update(state => { state.availableVersion = manifest.version; state.availableIdentity = identity; state.totalBytes = manifest.files.reduce((sum, file) => sum + BigInt(file.sizeBytes), 0n); });
    const staging = await mkdtemp(join(this.root, '.download-'));
    try {
      const base = validatedUrl(url);
      for (const file of manifest.files) {
        const destination = join(staging, file.path); await mkdir(dirname(destination), { recursive: true });
        const response = await modelRequest(new URL(`${name}/${file.path}`, base));
        const output = await open(destination, 'w');
        try {
          let received = 0;
          for await (const raw of response) {
            const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
            received += chunk.length;
            if (received > file.sizeBytes) { response.destroy(); throw new DoclingError('Models', '模型下载超过清单大小'); }
            await output.writeFile(chunk); this.update(state => { state.downloadedBytes += BigInt(chunk.length); });
          }
          await output.sync();
        } finally { await output.close(); }
      }
      this.update(state => { state.state = 'verifying'; });
      try { await verifyModelResources(staging, manifest); }
      catch (cause) { throw new DoclingError('Models', String(cause), { cause }); }
      const bytes = Buffer.from(JSON.stringify(manifest, null, 2)); await writeFile(join(staging, 'manifest.json'), bytes);
      if (this.validator) {
        const executable = await prepareExecutable(this.validator, dirname(this.root));
        await validateModels(executable, staging);
      }
      const destination = join(this.root, name);
      let exists = true;
      try { await readFile(join(destination, 'manifest.json')); }
      catch (cause) { if (cause && typeof cause === 'object' && 'code' in cause && cause.code === 'ENOENT') exists = false; else throw cause; }
      if (exists) {
        try { await verifyModelResources(destination, manifest); }
        catch {
          const backup = join(this.root, `.corrupt-${randomUUID()}`); await rename(destination, backup);
          try { await rename(staging, destination); }
          catch (cause) { await rename(backup, destination); throw cause; }
          // The damaged copy is preserved for diagnosis and is never reactivated.
        }
      } else await rename(staging, destination);
      await atomicWrite(join(this.root, 'active.json'), bytes);
    } finally { await rm(staging, { recursive: true, force: true }); }
  }
  storageReport() { return storageReport(this); }
  beginRemoval() { return beginRemoval(this); }
  removeModels() { return removeModels(this); }
}
async function validateModels(executable: string, directory: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(executable, ['--validate-models', '1', '--model-directory', directory],
      { cwd: directory, env: configureModelEnvironment(process.env, directory), stdio: 'ignore' });
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill(); }, 90_000);
    child.once('error', cause => { clearTimeout(timer); reject(new DoclingError('File', cause.message, { cause })); });
    child.once('exit', code => {
      clearTimeout(timer);
      if (timedOut) reject(new DoclingError('Models', '模型加载验证超时，保留旧模型'));
      else if (code !== 0) reject(new DoclingError('Models', '模型无法由当前 FP32 引擎加载，保留旧模型'));
      else resolve();
    });
  });
}
export async function atomicWrite(path: string, bytes: Uint8Array): Promise<void> {
  const temporary = join(dirname(path), `.atomic-${randomUUID()}`); const file = await open(temporary, 'wx', 0o600);
  try {
    try { await file.writeFile(bytes); await file.sync(); }
    finally { await file.close(); }
    await rename(temporary, path);
  } finally { await rm(temporary, { force: true }).catch(() => undefined); }
}
export function validatedUrl(value: string): URL {
  let url: URL;
  try { url = new URL(value); }
  catch (cause) { throw new DoclingError('Models', '模型更新源 URL 无效', { cause }); }
  if (!(url.protocol === 'https:' || url.protocol === 'http:' && url.hostname === '127.0.0.1') || url.username || url.password
    || url.search || url.hash || !url.pathname.endsWith('/latest.json')) {
    throw new DoclingError('Models', '模型更新源须为 HTTPS 或本机 127.0.0.1 HTTP 的 latest.json');
  }
  return url;
}
async function fetchManifest(url: string): Promise<ModelManifest> {
  const response = await modelRequest(validatedUrl(url), 15_000); const chunks: Buffer[] = []; let size = 0;
  for await (const raw of response) {
    const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw); size += chunk.length;
    if (size > 64 * 1024) { response.destroy(); throw new DoclingError('Models', '模型清单过大'); }
    chunks.push(chunk);
  }
  return manifestFromBytes(Buffer.concat(chunks));
}
function manifestFromBytes(bytes: Buffer): ModelManifest {
  let value: unknown;
  try { value = ModelManifestSerde.decode(bytes); }
  catch (cause) { throw new DoclingError('InvalidResponse', String(cause), { cause }); }
  try { return decodeModelManifest(value); }
  catch (cause) { throw new DoclingError('Models', String(cause), { cause }); }
}
