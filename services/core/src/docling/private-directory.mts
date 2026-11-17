import { chmod, mkdir } from 'node:fs/promises';
/** User-scoped registry/token/executable state is private on Unix. */
export async function createPrivateDirectory(path: string): Promise<void> {
  await mkdir(path, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') await chmod(path, 0o700);
}
