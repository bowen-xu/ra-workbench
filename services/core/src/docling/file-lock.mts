import { open } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { flock } from 'fs-ext';

/** fs2-compatible inode locks: process exit releases them without deleting the lock file. */
export class FileLock {
  private constructor(private readonly file: FileHandle) {}
  static async acquire(path: string, mode: 'exclusive' | 'shared', nonBlocking = false): Promise<FileLock> {
    const file = await open(path, 'a+', 0o600);
    try {
      await new Promise<void>((resolve, reject) => flock(file.fd, `${mode === 'exclusive' ? 'ex' : 'sh'}${nonBlocking ? 'nb' : ''}`,
        (error: Error | null) => error ? reject(error) : resolve()));
      return new FileLock(file);
    } catch (cause) { await file.close(); throw cause; }
  }
  async close(): Promise<void> { await this.file.close(); }
}
export function wouldBlock(cause: unknown): boolean {
  return !!cause && typeof cause === 'object' && 'code' in cause && (cause.code === 'EAGAIN' || cause.code === 'EWOULDBLOCK');
}
