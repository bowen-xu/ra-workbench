import { lstat, mkdir, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { DoclingError } from '../error.mts';
import { FileLock, wouldBlock } from '../file-lock.mts';
import type { ModelResources } from '../models.mts';

export interface ModelStorageReport { totalBytes: number; installedVersion: string | null; downloading: boolean }
async function size(path: string): Promise<number> {
  const metadata = await lstat(path);
  if (metadata.isSymbolicLink()) throw new DoclingError('Models', '模型目录含符号链接，无法安全清理');
  if (metadata.isFile()) return metadata.size;
  let total = 0;
  for (const entry of await readdir(path)) total += await size(join(path, entry));
  if (!Number.isSafeInteger(total)) throw new DoclingError('Models', '模型目录大小超过精确整数范围');
  return total;
}
export async function storageReport(resources: ModelResources): Promise<ModelStorageReport> {
  let totalBytes: number;
  try { totalBytes = await size(resources.root); }
  catch (cause) { if (cause && typeof cause === 'object' && 'code' in cause && cause.code === 'ENOENT') totalBytes = 0; else throw cause; }
  let downloading = false;
  if (totalBytes || await lstat(resources.root).then(() => true, () => false)) {
    try { const lock = await FileLock.acquire(join(resources.root, 'download.lock'), 'exclusive', true); await lock.close(); }
    catch (cause) { if (wouldBlock(cause)) downloading = true; else throw cause; }
  }
  let installedVersion: string | null = null;
  try { installedVersion = (await resources.current())[0].version; }
  catch (cause) { if (!(cause instanceof Error)) throw cause; }
  return { totalBytes, installedVersion, downloading };
}
export async function beginRemoval(resources: ModelResources): Promise<FileLock> {
  await mkdir(resources.root, { recursive: true });
  try { return await FileLock.acquire(join(resources.root, 'download.lock'), 'exclusive', true); }
  catch (cause) {
    if (wouldBlock(cause)) throw new DoclingError('Models', '模型正在下载或清理，请稍后重试', { cause });
    throw new DoclingError('File', String(cause), { cause });
  }
}
export async function removeModels(resources: ModelResources): Promise<ModelStorageReport> {
  let usage: FileLock;
  try { usage = await FileLock.acquire(join(resources.root, 'usage.lock'), 'exclusive', true); }
  catch (cause) {
    if (wouldBlock(cause)) throw new DoclingError('Models', '模型仍被本地服务使用，请等待任务完成或其他客户端断开后重试', { cause });
    throw new DoclingError('File', String(cause), { cause });
  }
  try {
    // Check the whole tree before removing any entry. Locks retain their inode.
    await size(resources.root);
    for (const entry of await readdir(resources.root)) {
      if (entry === 'download.lock' || entry === 'usage.lock') continue;
      await rm(join(resources.root, entry), { recursive: true });
    }
    resources.reset();
    return { totalBytes: 0, installedVersion: null, downloading: false };
  } finally { await usage.close(); }
}
