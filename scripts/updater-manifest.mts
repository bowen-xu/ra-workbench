import {readFile} from 'node:fs/promises';
import path from 'node:path';

export type UpdaterTarget = 'darwin-aarch64' | 'darwin-x86_64';
export interface UpdaterPlatform {readonly signature: string; readonly url: string}
export interface UpdaterManifest {readonly version: string; readonly notes?: string; readonly pub_date: string; readonly platforms: Readonly<Record<string, UpdaterPlatform>>}

const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u;

export function updaterTarget(platform: NodeJS.Platform = process.platform, architecture = process.arch): UpdaterTarget {
  if (platform !== 'darwin') throw new Error(`UPDATER_PLATFORM_UNSUPPORTED: ${platform}`);
  if (architecture === 'arm64') return 'darwin-aarch64';
  if (architecture === 'x64') return 'darwin-x86_64';
  throw new Error(`UPDATER_ARCHITECTURE_UNSUPPORTED: ${architecture}`);
}

export function validateUpdaterManifest(value: unknown, expectedVersion?: string, target: UpdaterTarget = updaterTarget()): UpdaterManifest {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('UPDATER_MANIFEST_INVALID');
  const manifest = value as Record<string, unknown>;
  if (typeof manifest.version !== 'string' || !VERSION.test(manifest.version) || expectedVersion !== undefined && manifest.version !== expectedVersion) {
    throw new Error('UPDATER_MANIFEST_VERSION_INVALID');
  }
  if (typeof manifest.pub_date !== 'string' || !Number.isFinite(Date.parse(manifest.pub_date))) throw new Error('UPDATER_MANIFEST_DATE_INVALID');
  if (manifest.notes !== undefined && typeof manifest.notes !== 'string') throw new Error('UPDATER_MANIFEST_NOTES_INVALID');
  if (manifest.platforms === null || typeof manifest.platforms !== 'object' || Array.isArray(manifest.platforms)) throw new Error('UPDATER_MANIFEST_PLATFORMS_INVALID');
  const platforms = manifest.platforms as Record<string, unknown>, entry = platforms[target];
  if (Object.keys(platforms).length !== 1 || entry === null || typeof entry !== 'object' || Array.isArray(entry)) throw new Error('UPDATER_MANIFEST_TARGET_INVALID');
  const platform = entry as Record<string, unknown>;
  if (typeof platform.signature !== 'string' || platform.signature.trim() === '') throw new Error('UPDATER_MANIFEST_SIGNATURE_INVALID');
  if (typeof platform.url !== 'string') throw new Error('UPDATER_MANIFEST_URL_INVALID');
  const url = new URL(platform.url);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname))) throw new Error('UPDATER_MANIFEST_URL_INSECURE');
  return {version: manifest.version, ...(manifest.notes === undefined ? {} : {notes: manifest.notes}), pub_date: manifest.pub_date, platforms: {[target]: {signature: platform.signature, url: platform.url}}};
}

export async function readUpdaterManifest(filename: string, expectedVersion?: string, target: UpdaterTarget = updaterTarget()): Promise<UpdaterManifest> {
  const raw = JSON.parse(await readFile(path.resolve(filename), 'utf8')) as unknown;
  return validateUpdaterManifest(raw, expectedVersion, target);
}

export function updateUrl(baseUrl: string, version: string, archiveFilename: string): string {
  const base = new URL(baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`);
  return new URL(`releases/${encodeURIComponent(version)}/${encodeURIComponent(archiveFilename)}`, base).toString();
}

export function createUpdaterManifest(input: {readonly version: string; readonly archiveFilename: string; readonly signature: string; readonly baseUrl: string; readonly target?: UpdaterTarget; readonly pubDate?: string; readonly notes?: string}): UpdaterManifest {
  const target = input.target ?? updaterTarget();
  const manifest: UpdaterManifest = {version: input.version, ...(input.notes === undefined ? {} : {notes: input.notes}), pub_date: input.pubDate ?? new Date().toISOString(), platforms: {[target]: {signature: input.signature.trim(), url: updateUrl(input.baseUrl, input.version, input.archiveFilename)}}};
  return validateUpdaterManifest(manifest, input.version, target);
}
