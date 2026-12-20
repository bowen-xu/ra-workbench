import {execFile} from 'node:child_process';
import {createHash, randomUUID} from 'node:crypto';
import {createReadStream, createWriteStream} from 'node:fs';
import {lstat, mkdir, mkdtemp, readdir, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {promisify} from 'node:util';
import {compareUpdaterVersions, validateUpdaterManifest, updaterTarget, type UpdaterManifest} from '../../../../scripts/updater-manifest.mts';
import {createBlake2b512, signatureDigestAlgorithm, verifyMinisignDigest} from '../../../../scripts/minisign-verify.mts';
import {installDirectory} from './updater-install-transaction.js';

const PROGRESS_THROTTLE_MS = 80;
const PROGRESS_THROTTLE_BYTES = 2 * 1024 * 1024;

const execFileAsync = promisify(execFile);

export interface UpdaterDownloadReceipt {
  readonly token: string;
  readonly version: string;
  readonly sizeBytes: number;
  readonly sha256: string;
}

export interface UpdaterInstallOutcome {
  readonly joined: true;
  readonly result:
    | {readonly ok: true}
    | {readonly ok: false; readonly error: {readonly kind: string; readonly message?: string; readonly status?: number | null; readonly timeout?: boolean; readonly connect?: boolean}};
}

export interface UpdaterAdapterOptions {
  readonly manifestUrl?: string;
  readonly publicKey?: string;
  readonly fetchImpl: (input: string, init?: RequestInit) => Promise<Response>;
  readonly currentExecutablePath: () => string;
  readonly tempDirectory: () => string;
  readonly onRelaunch: () => void;
  readonly beforeRelaunch?: () => Promise<void>;
  readonly onDownloadProgress?: (token: string, chunkLength: number, totalBytes: number | null) => void;
}

interface StagedDownload {
  readonly directory: string;
  readonly dmgPath: string;
  readonly sha256: string;
  readonly sizeBytes: number;
}

interface RecordUpdate {
  readonly token: string;
  readonly version: string;
  readonly url: string;
  readonly signature: string;
  staged?: StagedDownload;
}

function failure(code: string, message: string): Error {
  return Object.assign(new Error(message), {code});
}

function manifestTarget(manifest: UpdaterManifest): {readonly url: string; readonly signature: string} {
  const target = manifest.platforms[updaterTarget()];
  if (target === undefined) throw failure('UPDATER_TARGET_MISSING', '当前平台没有更新成品');
  return target;
}

function mapInstallError(cause: unknown): {readonly kind: string; readonly message?: string; readonly status?: number | null} {
  const code = cause !== null && typeof cause === 'object' && 'code' in cause && typeof cause.code === 'string' ? cause.code : undefined;
  const message = cause instanceof Error ? cause.message : typeof cause === 'string' ? cause : '安装失败';
  if (code === 'EACCES' || code === 'EPERM') return {kind: 'AuthenticationFailed', message};
  if (code === 'UPDATER_APP_NOT_FOUND') return {kind: 'BinaryNotFoundInArchive', message};
  if (code !== undefined && code.startsWith('MINISIGN_')) return {kind: 'Minisign', message};
  return {kind: 'Other', message: code && !message.includes(code) ? `${message}（${code}）` : message};
}

async function findApplication(root: string): Promise<string> {
  const entries = await readdir(root, {withFileTypes: true});
  for (const entry of entries) {
    const candidate = path.join(root, entry.name);
    if (entry.isDirectory() && entry.name.endsWith('.app')) return candidate;
    if (entry.isDirectory()) {
      const nested = await readdir(candidate, {withFileTypes: true});
      const application = nested.find(value => value.isDirectory() && value.name.endsWith('.app'));
      if (application !== undefined) return path.join(candidate, application.name);
    }
  }
  throw failure('UPDATER_APP_NOT_FOUND', '更新磁盘映像中没有应用程序');
}

export function currentApplicationBundle(executablePath: string): string {
  let candidate = path.resolve(executablePath);
  for (let index = 0; index < 5; index += 1) {
    if (candidate.endsWith('.app')) return candidate;
    candidate = path.dirname(candidate);
  }
  throw failure('UPDATER_CURRENT_APP_INVALID', '无法定位当前应用程序目录');
}

async function hashFileSha256(filePath: string): Promise<string> {
  const sha256 = createHash('sha256');
  for await (const chunk of createReadStream(filePath)) {
    sha256.update(chunk);
  }
  return sha256.digest('hex');
}

async function copyAppBundlePreservingMetadata(source: string, destination: string): Promise<void> {
  // On macOS, `/usr/bin/ditto` preserves Framework symlinks, extended attributes,
  // permissions, and code-signing layout inside `.app` bundles.
  await execFileAsync('/usr/bin/ditto', [source, destination], {maxBuffer: 16 * 1024 * 1024});
}

async function installDmgFile(dmgPath: string, currentExecutablePath: string, tempRoot: string): Promise<void> {
  if (process.platform !== 'darwin') throw failure('UPDATER_PLATFORM_UNSUPPORTED', '当前平台不支持 DMG 更新');
  const current = currentApplicationBundle(currentExecutablePath);
  const root = path.dirname(current);
  const temporary = await mkdtemp(path.join(tempRoot, 'research-assistant-mount-'));
  const mount = path.join(temporary, 'mount');
  const candidate = path.join(root, `.${path.basename(current)}.candidate-${process.pid}`);
  const backup = path.join(root, `.${path.basename(current)}.backup-${process.pid}`);
  await mkdir(mount);
  let attached = false;
  try {
    await execFileAsync('hdiutil', ['attach', dmgPath, '-nobrowse', '-readonly', '-noverify', '-noautoopen', '-mountpoint', mount]);
    attached = true;
    const source = await findApplication(mount);
    if ((await lstat(candidate).catch(() => null)) !== null) throw failure('UPDATER_CANDIDATE_EXISTS', '更新候选目录已存在');
    await copyAppBundlePreservingMetadata(source, candidate);
    await installDirectory({root, current, candidate, backup});
  } catch (cause) {
    await rm(candidate, {recursive: true, force: true}).catch(() => undefined);
    throw cause;
  } finally {
    if (attached) await execFileAsync('hdiutil', ['detach', mount, '-force']).catch(() => undefined);
    await rm(temporary, {recursive: true, force: true}).catch(() => undefined);
  }
}

async function writeStreamChunk(stream: ReturnType<typeof createWriteStream>, chunk: Uint8Array): Promise<void> {
  if (stream.write(chunk)) return;
  await new Promise<void>((resolve, reject) => {
    const onDrain = () => { cleanup(); resolve(); };
    const onError = (cause: Error) => { cleanup(); reject(cause); };
    const cleanup = () => {
      stream.removeListener('drain', onDrain);
      stream.removeListener('error', onError);
    };
    stream.once('drain', onDrain);
    stream.once('error', onError);
  });
}

async function closeWriteStream(stream: ReturnType<typeof createWriteStream>): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    stream.once('error', reject);
    stream.end(() => resolve());
  });
}

/** Main-process owner of the update feed, streaming download, Minisign
 * verification, and staged DMG file. Only lightweight receipts cross IPC. */
export class MainProcessUpdaterAdapter {
  private readonly updates = new Map<string, RecordUpdate>();
  private readonly manifestUrl: string | undefined;
  private readonly publicKey: string | undefined;
  private readonly fetchImpl: UpdaterAdapterOptions['fetchImpl'];
  private readonly currentExecutablePath: () => string;
  private readonly tempDirectory: () => string;
  private readonly onRelaunch: () => void;
  private readonly beforeRelaunch: (() => Promise<void>) | undefined;
  private readonly onDownloadProgress: UpdaterAdapterOptions['onDownloadProgress'];

  constructor(options: UpdaterAdapterOptions) {
    this.manifestUrl = options.manifestUrl;
    this.publicKey = options.publicKey;
    this.fetchImpl = options.fetchImpl;
    this.currentExecutablePath = options.currentExecutablePath;
    this.tempDirectory = options.tempDirectory;
    this.onRelaunch = options.onRelaunch;
    this.beforeRelaunch = options.beforeRelaunch;
    this.onDownloadProgress = options.onDownloadProgress;
  }

  async check(currentVersion: string): Promise<{readonly token: string; readonly version: string} | null> {
    if (this.manifestUrl === undefined || this.manifestUrl.trim() === '') throw failure('UPDATER_MANIFEST_URL_MISSING', '更新源未配置');
    const response = await this.fetchImpl(this.manifestUrl, {signal: AbortSignal.timeout(30_000)});
    if (!response.ok) throw failure('UPDATER_MANIFEST_HTTP', `更新清单 HTTP ${response.status}`);
    const manifest = validateUpdaterManifest(await response.json(), undefined, updaterTarget());
    const target = manifestTarget(manifest);
    if (compareUpdaterVersions(manifest.version, currentVersion) <= 0) return null;
    await this.cleanupAllStaged();
    this.updates.clear();
    const token = randomUUID();
    this.updates.set(token, {token, version: manifest.version, url: target.url, signature: target.signature});
    return {token, version: manifest.version};
  }

  async download(token: string): Promise<UpdaterDownloadReceipt> {
    const update = this.updates.get(token);
    if (update === undefined) throw failure('UPDATER_TOKEN_INVALID', '更新操作已失效，请重新检查');
    if (this.publicKey === undefined || this.publicKey.trim() === '') throw failure('UPDATER_PUBLIC_KEY_MISSING', '更新公钥未配置');
    if (update.staged !== undefined) {
      await rm(update.staged.directory, {recursive: true, force: true}).catch(() => undefined);
      delete update.staged;
    }

    const response = await this.fetchImpl(update.url, {signal: AbortSignal.timeout(300_000)});
    if (!response.ok) throw failure('UPDATER_ARCHIVE_HTTP', `更新包 HTTP ${response.status}`);
    if (response.body === null) throw failure('UPDATER_ARCHIVE_EMPTY', '更新服务未返回安装包内容');

    const contentLengthHeader = response.headers.get('content-length');
    const parsedLength = contentLengthHeader !== null && /^\d+$/u.test(contentLengthHeader) ? Number(contentLengthHeader) : null;
    const totalBytes = parsedLength !== null && Number.isSafeInteger(parsedLength) && parsedLength > 0 ? parsedLength : null;

    const digestAlg = signatureDigestAlgorithm(update.signature);
    const stagingDir = await mkdtemp(path.join(this.tempDirectory(), 'research-assistant-download-'));
    const dmgPath = path.join(stagingDir, 'update.dmg');
    const archiveHash = digestAlg === 'sha512' ? createHash('sha512') : createBlake2b512();
    const sha256 = createHash('sha256');
    const writer = createWriteStream(dmgPath, {flags: 'wx', mode: 0o600, highWaterMark: 1024 * 1024});
    const reader = response.body.getReader();
    let sizeBytes = 0;
    let pendingProgressBytes = 0;
    let lastProgressAt = 0;

    try {
      for (;;) {
        const {done, value} = await reader.read();
        if (done) break;
        if (value.byteLength === 0) continue;
        archiveHash.update(value);
        sha256.update(value);
        await writeStreamChunk(writer, value);
        sizeBytes += value.byteLength;
        pendingProgressBytes += value.byteLength;
        const now = Date.now();
        if (pendingProgressBytes >= PROGRESS_THROTTLE_BYTES || now - lastProgressAt >= PROGRESS_THROTTLE_MS) {
          this.onDownloadProgress?.(token, pendingProgressBytes, totalBytes);
          pendingProgressBytes = 0;
          lastProgressAt = now;
        }
      }
      if (pendingProgressBytes > 0) {
        this.onDownloadProgress?.(token, pendingProgressBytes, totalBytes);
        pendingProgressBytes = 0;
      }
      await closeWriteStream(writer);
      if (totalBytes !== null && sizeBytes !== totalBytes) {
        throw failure('UPDATER_ARCHIVE_TRUNCATED', `更新包下载不完整（已接收 ${sizeBytes}/${totalBytes} 字节）`);
      }
      verifyMinisignDigest(archiveHash.digest(), this.publicKey, update.signature, digestAlg);
      const digestHex = sha256.digest('hex');
      update.staged = {directory: stagingDir, dmgPath, sha256: digestHex, sizeBytes};
      return {token, version: update.version, sizeBytes, sha256: digestHex};
    } catch (cause) {
      reader.cancel().catch(() => undefined);
      writer.destroy();
      await rm(stagingDir, {recursive: true, force: true}).catch(() => undefined);
      throw cause;
    } finally {
      reader.releaseLock();
    }
  }

  async install(token: string, fallbackBytes?: Uint8Array): Promise<UpdaterInstallOutcome> {
    const update = this.updates.get(token);
    if (update === undefined) {
      return {joined: true, result: {ok: false, error: {kind: 'Other', message: '更新操作已失效，请重新检查（UPDATER_TOKEN_INVALID）'}}};
    }
    try {
      if (update.staged !== undefined) {
        const currentSha = await hashFileSha256(update.staged.dmgPath);
        if (currentSha !== update.staged.sha256) {
          throw failure('MINISIGN_SIGNATURE_INVALID', '已下载的更新包内容已变更，已中止安装');
        }
        await installDmgFile(update.staged.dmgPath, this.currentExecutablePath(), this.tempDirectory());
        await rm(update.staged.directory, {recursive: true, force: true}).catch(() => undefined);
        delete update.staged;
        return {joined: true, result: {ok: true}};
      }
      if (fallbackBytes !== undefined && fallbackBytes.byteLength > 0) {
        const fallbackDir = await mkdtemp(path.join(this.tempDirectory(), 'research-assistant-install-'));
        const fallbackDmg = path.join(fallbackDir, 'update.dmg');
        try {
          await writeFile(fallbackDmg, fallbackBytes, {flag: 'wx', mode: 0o600});
          await installDmgFile(fallbackDmg, this.currentExecutablePath(), this.tempDirectory());
          return {joined: true, result: {ok: true}};
        } finally {
          await rm(fallbackDir, {recursive: true, force: true}).catch(() => undefined);
        }
      }
      throw failure('UPDATER_STAGED_ARCHIVE_MISSING', '未找到已验签的更新安装包，请重新下载');
    } catch (cause) {
      return {joined: true, result: {ok: false, error: mapInstallError(cause)}};
    }
  }

  async restart(): Promise<void> {
    await this.cleanupAllStaged();
    if (this.beforeRelaunch !== undefined) {
      await this.beforeRelaunch().catch(() => undefined);
    }
    this.onRelaunch();
  }

  dispose(): void {
    void this.cleanupAllStaged();
    this.updates.clear();
  }

  private async cleanupAllStaged(): Promise<void> {
    const dirs: string[] = [];
    for (const entry of this.updates.values()) {
      if (entry.staged !== undefined) {
        dirs.push(entry.staged.directory);
        delete entry.staged;
      }
    }
    await Promise.all(dirs.map(directory => rm(directory, {recursive: true, force: true}).catch(() => undefined)));
  }
}
