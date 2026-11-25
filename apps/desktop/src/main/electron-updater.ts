import {net, app} from 'electron';
import {randomUUID} from 'node:crypto';
import {validateUpdaterManifest, updaterTarget, type UpdaterManifest} from '../../../../scripts/updater-manifest.mjs';
import {verifyMinisign} from '../../../../scripts/minisign-verify.mjs';

interface RecordUpdate {readonly token: string; readonly version: string; readonly url: string; readonly signature: string}
function failure(code: string, message: string): Error {return Object.assign(new Error(message), {code});}
function manifestTarget(manifest: UpdaterManifest): {readonly url: string; readonly signature: string} {const target = manifest.platforms[updaterTarget()]; if (target === undefined) throw failure('UPDATER_TARGET_MISSING', '当前平台没有更新成品'); return target;}

/** Main-process owner of the update feed and verified archive bytes. It is
 * deliberately injectable through the finite host operation surface; Core
 * never receives the feed URL, signature, or public key. */
export class ElectronUpdaterAdapter {
  private readonly updates = new Map<string, RecordUpdate>();
  constructor(private readonly manifestUrl = process.env.RESEARCH_ASSISTANT_UPDATE_MANIFEST_URL,
    private readonly publicKey = process.env.RESEARCH_ASSISTANT_UPDATE_PUBLIC_KEY) {}
  async check(currentVersion: string): Promise<{readonly token: string; readonly version: string} | null> {
    if (this.manifestUrl === undefined || this.manifestUrl.trim() === '') throw failure('UPDATER_MANIFEST_URL_MISSING', '更新源未配置');
    const response = await net.fetch(this.manifestUrl, {signal: AbortSignal.timeout(30_000)});
    if (!response.ok) throw failure('UPDATER_MANIFEST_HTTP', `更新清单 HTTP ${response.status}`);
    const manifest = validateUpdaterManifest(await response.json(), undefined, updaterTarget()), target = manifestTarget(manifest);
    if (manifest.version === currentVersion) return null;
    const token = randomUUID(); this.updates.set(token, {token, version: manifest.version, url: target.url, signature: target.signature}); return {token, version: manifest.version};
  }
  async download(token: string): Promise<{readonly token: string; readonly version: string; readonly bytes: Uint8Array}> {
    const update = this.updates.get(token); if (update === undefined) throw failure('UPDATER_TOKEN_INVALID', '更新操作已失效，请重新检查');
    if (this.publicKey === undefined || this.publicKey.trim() === '') throw failure('UPDATER_PUBLIC_KEY_MISSING', '更新公钥未配置');
    const response = await net.fetch(update.url, {signal: AbortSignal.timeout(120_000)}); if (!response.ok) throw failure('UPDATER_ARCHIVE_HTTP', `更新包 HTTP ${response.status}`);
    const bytes = new Uint8Array(await response.arrayBuffer()); verifyMinisign(bytes, this.publicKey, update.signature); return {token, version: update.version, bytes};
  }
  async install(_token: string, _bytes: Uint8Array): Promise<never> {throw failure('UPDATER_INSTALL_NOT_CONNECTED', 'Electron 安装器尚未接入');}
  restart(): never {app.relaunch(); app.exit(0); throw failure('UPDATER_RESTART_REQUESTED', '应用正在重启');}
}
