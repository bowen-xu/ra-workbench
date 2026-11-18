import { open } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import {acquireOwnedFileLock} from '../runtime/file-lock.mts';

/** fs2-compatible inode locks: process exit releases them without deleting the lock file. */
export class FileLock {
  private constructor(private readonly file: FileHandle) {}
  static async acquire(path: string, mode: 'exclusive' | 'shared', nonBlocking = false, signal?: AbortSignal): Promise<FileLock> {
    signal?.throwIfAborted();
    // Opening and acquisition remain supervised after caller cancellation,
    // just as the original started spawn_blocking closure retained its File.
    const file = await acquireOwnedFileLock(open(path, 'a+', 0o600), mode, nonBlocking, signal);
    return new FileLock(file);
  }
  async close(): Promise<void> { await this.file.close(); }
}
export function wouldBlock(cause: unknown): boolean {
  return !!cause && typeof cause === 'object' && 'code' in cause && (cause.code === 'EAGAIN' || cause.code === 'EWOULDBLOCK');
}
