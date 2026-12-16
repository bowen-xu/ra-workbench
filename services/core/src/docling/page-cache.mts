import { lstat, readdir, readFile, rm } from 'node:fs/promises';
import type { Dirent } from 'node:fs';
import { join } from 'node:path';
import { DoclingError } from './error.mts';
import { processIsAlive } from './launcher.mts';
import type { DoclingServiceManager } from './manager.mts';
import { readRegistry, validateRegistry } from './protocol.mts';

export const PAGE_CACHE_DIRECTORY_NAME = 'page-cache';
export const PAGE_CACHE_ACTIVE_SKIPPED_WARNING = 'docling_page_cache_active_skipped';

export interface PageCacheClearReport {
  readonly deletedBytes: bigint;
  readonly deletedFileCount: bigint;
  readonly skippedActiveCount: bigint;
  readonly warnings: readonly string[];
}

export function pageCacheDirectory(serviceDirectory: string): string {
  return join(serviceDirectory, PAGE_CACHE_DIRECTORY_NAME);
}

async function measureNoSymlinks(path: string): Promise<readonly [bigint, bigint]> {
  const metadata = await lstat(path, { bigint: true });
  if (metadata.isSymbolicLink()) throw new DoclingError('File', 'Docling 页面缓存目录包含符号链接，无法安全访问');
  if (metadata.isFile()) return [metadata.size, 1n];
  if (!metadata.isDirectory()) return [0n, 0n];
  let totalBytes = 0n;
  let totalFiles = 0n;
  for (const entry of await readdir(path)) {
    const [bytes, files] = await measureNoSymlinks(join(path, entry));
    totalBytes += bytes;
    totalFiles += files;
  }
  return [totalBytes, totalFiles];
}

export async function pageCacheStorageBytes(directory: string): Promise<bigint> {
  try {
    const [bytes] = await measureNoSymlinks(directory);
    return bytes;
  } catch (cause) {
    if (cause && typeof cause === 'object' && 'code' in cause && cause.code === 'ENOENT') return 0n;
    throw cause;
  }
}

export async function clearPageCacheOnDisk(directory: string): Promise<PageCacheClearReport> {
  let rootMeta;
  try { rootMeta = await lstat(directory); }
  catch (cause) {
    if (cause && typeof cause === 'object' && 'code' in cause && cause.code === 'ENOENT') {
      return { deletedBytes: 0n, deletedFileCount: 0n, skippedActiveCount: 0n, warnings: [] };
    }
    throw new DoclingError('File', String(cause), { cause });
  }
  if (rootMeta.isSymbolicLink()) throw new DoclingError('File', 'Docling 页面缓存目录包含符号链接，无法安全清理');
  if (!rootMeta.isDirectory()) throw new DoclingError('File', 'Docling 页面缓存路径不是目录');
  // Inspect the full tree before deleting anything so symlinks abort cleanly.
  const entries = await readdir(directory);
  const measured: Array<readonly [string, bigint, bigint]> = [];
  for (const entry of entries) {
    const entryPath = join(directory, entry);
    const [bytes, files] = await measureNoSymlinks(entryPath);
    measured.push([entryPath, bytes, files]);
  }
  let deletedBytes = 0n;
  let deletedFileCount = 0n;
  for (const [entryPath, bytes, files] of measured) {
    await rm(entryPath, { recursive: true, force: true });
    deletedBytes += bytes;
    deletedFileCount += files;
  }
  return { deletedBytes, deletedFileCount, skippedActiveCount: 0n, warnings: [] };
}

interface DaemonClearResponse {
  deletedBytes?: unknown;
  deletedFileCount?: unknown;
  skippedActiveCount?: unknown;
}

function toBigIntCount(value: unknown): bigint {
  if (typeof value === 'bigint') return value >= 0n ? value : 0n;
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return BigInt(value);
  return 0n;
}

async function requestDaemonPageCacheClear(baseUrl: string, token: string): Promise<PageCacheClearReport | 'unsupported'> {
  const response = await fetch(`${baseUrl}/local-service/v1/page-cache`, {
    method: 'DELETE',
    headers: { 'X-Api-Key': token },
    signal: AbortSignal.timeout(5000),
  });
  if (response.status === 404 || response.status === 405) return 'unsupported';
  if (!response.ok) throw new DoclingError('Request', `Docling 清理页面缓存失败（HTTP ${response.status}）`);
  const parsed = await response.json() as DaemonClearResponse;
  const deletedBytes = toBigIntCount(parsed.deletedBytes);
  const deletedFileCount = toBigIntCount(parsed.deletedFileCount);
  const skippedActiveCount = toBigIntCount(parsed.skippedActiveCount);
  const warnings = skippedActiveCount > 0n ? [PAGE_CACHE_ACTIVE_SKIPPED_WARNING] : [];
  return { deletedBytes, deletedFileCount, skippedActiveCount, warnings };
}

async function discoverLiveDaemons(serviceDirectory: string): Promise<Array<{ baseUrl: string; token: string }>> {
  const candidates: string[] = [serviceDirectory];
  let entries: Dirent[];
  try { entries = await readdir(join(serviceDirectory, 'instances'), { withFileTypes: true }); }
  catch (cause) {
    if (cause && typeof cause === 'object' && 'code' in cause && cause.code === 'ENOENT') entries = [];
    else throw cause;
  }
  for (const entry of entries) {
    if (entry.isDirectory()) candidates.push(join(serviceDirectory, 'instances', entry.name));
  }
  const live: Array<{ baseUrl: string; token: string }> = [];
  const seen = new Set<string>();
  for (const directory of candidates) {
    try {
      const record = await readRegistry(join(directory, 'docling-service.json'));
      if (!record || !processIsAlive(record.pid)) continue;
      validateRegistry(record);
      if (seen.has(record.httpBaseUrl)) continue;
      const token = (await readFile(join(directory, 'docling-service.token'), 'utf8')).trim();
      if (!token) continue;
      seen.add(record.httpBaseUrl);
      live.push({ baseUrl: record.httpBaseUrl, token });
    } catch {
      // Ignore stale/incompatible instance directories during best-effort daemon discovery.
    }
  }
  return live;
}

export async function clearManagerPageCache(manager: DoclingServiceManager): Promise<PageCacheClearReport> {
  const connected = manager.state.state === 'connected' ? manager.state.service : null;
  if (connected) {
    try {
      const cleared = await requestDaemonPageCacheClear(connected.baseUrl, connected.token);
      if (cleared !== 'unsupported') return cleared;
    } catch (cause) {
      if (cause instanceof DoclingError) throw cause;
      // Fall through to discovery / offline cleanup if daemon exited concurrently.
    }
  }
  const live = await discoverLiveDaemons(manager.serviceDirectory);
  for (const daemon of live) {
    try {
      const cleared = await requestDaemonPageCacheClear(daemon.baseUrl, daemon.token);
      if (cleared !== 'unsupported') return cleared;
    } catch {
      // Try remaining daemons or fall back to direct cleanup if none are active.
    }
  }
  return clearPageCacheOnDisk(pageCacheDirectory(manager.serviceDirectory));
}
