import {net, app} from 'electron';
import {execFile} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {cp, lstat, mkdir, mkdtemp, readdir, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {compareUpdaterVersions, validateUpdaterManifest, updaterTarget, type UpdaterManifest} from '../../../../scripts/updater-manifest.mjs';
import {verifyMinisign} from '../../../../scripts/minisign-verify.mjs';
import {installDirectory} from './updater-install-transaction.js';

interface RecordUpdate {readonly token: string; readonly version: string; readonly url: string; readonly signature: string}
function failure(code: string, message: string): Error {return Object.assign(new Error(message), {code});}
function manifestTarget(manifest: UpdaterManifest): {readonly url: string; readonly signature: string} {const target = manifest.platforms[updaterTarget()]; if (target === undefined) throw failure('UPDATER_TARGET_MISSING', '当前平台没有更新成品'); return target;}
const execFileAsync = promisify(execFile);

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

function currentApplicationBundle(): string {
  let candidate = path.resolve(app.getPath('exe'));
  for (let index = 0; index < 5; index += 1) {
    if (candidate.endsWith('.app')) return candidate;
    candidate = path.dirname(candidate);
  }
  throw failure('UPDATER_CURRENT_APP_INVALID', '无法定位当前应用程序目录');
}

async function installDmg(bytes: Uint8Array): Promise<void> {
  if (process.platform !== 'darwin') throw failure('UPDATER_PLATFORM_UNSUPPORTED', '当前平台不支持 DMG 更新');
  const current = currentApplicationBundle(), root = path.dirname(current), temporary = await mkdtemp(path.join(app.getPath('temp'), 'research-assistant-update-'));
  const dmg = path.join(temporary, 'update.dmg'), mount = path.join(temporary, 'mount');
  const candidate = path.join(root, `.${path.basename(current)}.candidate-${process.pid}`), backup = path.join(root, `.${path.basename(current)}.backup-${process.pid}`);
  await mkdir(mount);
  let attached = false;
  try {
    await writeFile(dmg, bytes, {flag: 'wx'});
    await execFileAsync('hdiutil', ['attach', dmg, '-nobrowse', '-readonly', '-mountpoint', mount]); attached = true;
    const source = await findApplication(mount);
    if ((await lstat(candidate).catch(() => null)) !== null) throw failure('UPDATER_CANDIDATE_EXISTS', '更新候选目录已存在');
    await cp(source, candidate, {recursive: true, force: false});
    await installDirectory({root, current, candidate, backup});
  } catch (cause) {
    await rm(candidate, {recursive: true, force: true}).catch(() => undefined);
    throw cause;
  } finally {
    if (attached) await execFileAsync('hdiutil', ['detach', mount, '-force']).catch(() => undefined);
    await rm(temporary, {recursive: true, force: true});
  }
}

interface BundledUpdaterConfig {readonly manifestUrl?: string; readonly publicKey?: string}

function readBundledUpdaterConfig(): BundledUpdaterConfig {
  try {
    const applicationRoot = fileURLToPath(new URL('../../../../', import.meta.url));
    const manifest = JSON.parse(readFileSync(path.join(applicationRoot, 'package.json'), 'utf8')) as {
      readonly researchAssistantUpdater?: {readonly manifestUrl?: unknown; readonly publicKey?: unknown};
    };
    const updater = manifest.researchAssistantUpdater;
    if (!updater || typeof updater !== 'object') return {};
    return {
      ...(typeof updater.manifestUrl === 'string' && updater.manifestUrl.trim() ? {manifestUrl: updater.manifestUrl.trim()} : {}),
      ...(typeof updater.publicKey === 'string' && updater.publicKey.trim() ? {publicKey: updater.publicKey.trim()} : {}),
    };
  } catch {
    return {};
  }
}

/** Main-process owner of the update feed and verified archive bytes. It is
 * deliberately injectable through the finite host operation surface; Core
 * never receives the feed URL, signature, or public key. */
export class ElectronUpdaterAdapter {
  private readonly updates = new Map<string, RecordUpdate>();
  private readonly manifestUrl: string | undefined;
  private readonly publicKey: string | undefined;
  constructor(manifestUrl?: string, publicKey?: string) {
    const bundled = readBundledUpdaterConfig();
    this.manifestUrl = manifestUrl ?? process.env.RESEARCH_ASSISTANT_UPDATE_MANIFEST_URL ?? bundled.manifestUrl;
    this.publicKey = publicKey ?? process.env.RESEARCH_ASSISTANT_UPDATE_PUBLIC_KEY ?? bundled.publicKey;
  }
  async check(currentVersion: string): Promise<{readonly token: string; readonly version: string} | null> {
    if (this.manifestUrl === undefined || this.manifestUrl.trim() === '') throw failure('UPDATER_MANIFEST_URL_MISSING', '更新源未配置');
    const response = await net.fetch(this.manifestUrl, {signal: AbortSignal.timeout(30_000)});
    if (!response.ok) throw failure('UPDATER_MANIFEST_HTTP', `更新清单 HTTP ${response.status}`);
    const manifest = validateUpdaterManifest(await response.json(), undefined, updaterTarget()), target = manifestTarget(manifest);
    if (compareUpdaterVersions(manifest.version, currentVersion) <= 0) return null;
    const token = randomUUID(); this.updates.set(token, {token, version: manifest.version, url: target.url, signature: target.signature}); return {token, version: manifest.version};
  }
  async download(token: string): Promise<{readonly token: string; readonly version: string; readonly bytes: Uint8Array}> {
    const update = this.updates.get(token); if (update === undefined) throw failure('UPDATER_TOKEN_INVALID', '更新操作已失效，请重新检查');
    if (this.publicKey === undefined || this.publicKey.trim() === '') throw failure('UPDATER_PUBLIC_KEY_MISSING', '更新公钥未配置');
    const response = await net.fetch(update.url, {signal: AbortSignal.timeout(120_000)}); if (!response.ok) throw failure('UPDATER_ARCHIVE_HTTP', `更新包 HTTP ${response.status}`);
    const bytes = new Uint8Array(await response.arrayBuffer()); verifyMinisign(bytes, this.publicKey, update.signature); return {token, version: update.version, bytes};
  }
  async install(token: string, bytes: Uint8Array): Promise<void> {
    const update = this.updates.get(token); if (update === undefined) throw failure('UPDATER_TOKEN_INVALID', '更新操作已失效，请重新检查');
    await installDmg(bytes);
  }
  restart(): never {app.relaunch(); app.exit(0); throw failure('UPDATER_RESTART_REQUESTED', '应用正在重启');}
}
