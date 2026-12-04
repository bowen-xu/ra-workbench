/** Where a plugin may write a file for the user, and how: outside the
 * application's own data directory, never over what is already there unless a
 * free name is asked for, and through a synced temporary file renamed into
 * place. */
import {lstat, open, rename, stat, unlink} from 'node:fs/promises';
import path from 'node:path';
import {ParticipantError} from './index.mts';

export const MAX_SINGLE_FILE_BYTES = 64 * 1024 * 1024;

export function assertUnmanagedDestination(dataDir: string, destinationPath: string): string {
  const trimmed = destinationPath.trim();
  if (!path.isAbsolute(trimmed) || trimmed.includes('\0')) {
    throw new ParticipantError('invalid_input', '目标导出路径必须是绝对路径。');
  }
  const resolvedData = path.resolve(dataDir);
  const resolvedDest = path.resolve(trimmed);
  if (resolvedDest === resolvedData || resolvedDest.startsWith(`${resolvedData}${path.sep}`)) {
    throw new ParticipantError('unsafe_path', '不允许导出到应用托管数据目录内部。');
  }
  return resolvedDest;
}

export async function pickAvailableDestination(destinationPath: string, renameOnConflict: boolean): Promise<string> {
  if (!renameOnConflict) {
    if (await lstat(destinationPath).then(() => true, () => false)) {
      throw new ParticipantError('file_conflict', '目标导出路径已存在。');
    }
    return destinationPath;
  }
  if (!await lstat(destinationPath).then(() => true, () => false)) return destinationPath;
  const dir = path.dirname(destinationPath);
  const ext = path.extname(destinationPath);
  const stem = path.basename(destinationPath, ext);
  for (let n = 2; n <= 999; n += 1) {
    const candidate = path.join(dir, `${stem} (${n})${ext}`);
    if (!await lstat(candidate).then(() => true, () => false)) return candidate;
  }
  throw new ParticipantError('file_conflict', '无法为导出文件分配不冲突的文件名。');
}

export async function writeExternalAtomically(destinationPath: string, bytes: Uint8Array): Promise<void> {
  const parent = path.dirname(destinationPath);
  const parentInfo = await stat(parent).catch(() => undefined);
  if (parentInfo === undefined || !parentInfo.isDirectory()) {
    throw new ParticipantError('invalid_input', '目标导出目录不存在。');
  }
  const temp = path.join(parent, `.ra-export-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.tmp`);
  try {
    await using handle = await open(temp, 'wx', 0o644);
    await handle.writeFile(bytes);
    await handle.sync();
    await rename(temp, destinationPath);
  } catch (cause) {
    await unlink(temp).catch(() => undefined);
    throw new ParticipantError('storage_error', `外部文件写出失败：${cause instanceof Error ? cause.message : String(cause)}`);
  }
}
