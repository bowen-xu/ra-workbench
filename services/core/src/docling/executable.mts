/** One stable service path, atomically replaced without modifying mapped files. */
import { randomUUID } from 'node:crypto';
import { chmod, open, readFile, rename, rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { DoclingError } from './error.mts';
import { FileLock } from './file-lock.mts';
import { createPrivateDirectory } from './private-directory.mts';

export async function prepareExecutable(source: string, serviceRoot: string): Promise<string> {
  const bytes = await readFile(source); const directory = join(serviceRoot, 'bin');
  await createPrivateDirectory(directory);
  // Model instances have separate startup locks and share this publication lock.
  const publication = await FileLock.acquire(join(directory, 'publish.lock'), 'exclusive');
  try {
    const name = basename(source);
    if (!name || name === '.') throw new DoclingError('Start', '原生解析程序路径无效');
    const path = join(directory, name);
    try { if ((await readFile(path)).equals(bytes)) return path; }
    catch (cause) { if (!(cause && typeof cause === 'object' && 'code' in cause && cause.code === 'ENOENT')) throw cause; }
    const temporary = join(directory, `.publish-${randomUUID()}`); const file = await open(temporary, 'wx', 0o600);
    try {
      try { await file.writeFile(bytes); if (process.platform !== 'win32') await chmod(temporary, 0o755); await file.sync(); }
      finally { await file.close(); }
      await rename(temporary, path);
    } finally { await rm(temporary, { force: true }).catch(() => undefined); }
    return path;
  } catch (cause) { if (cause instanceof DoclingError) throw cause; throw new DoclingError('File', String(cause), { cause }); }
  finally { await publication.close(); }
}
