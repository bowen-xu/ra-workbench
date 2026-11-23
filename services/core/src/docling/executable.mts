/** One stable service path, atomically replaced without modifying mapped files. */
import { randomUUID } from 'node:crypto';
import { chmod, open, readFile, rename, rm, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DoclingError } from './error.mts';
import { FileLock } from './file-lock.mts';
import { createPrivateDirectory } from './private-directory.mts';

export async function prepareExecutable(source: string, serviceRoot: string): Promise<string> {
  const original = await readFile(source); let bytes = original;
  // The bundled Docling entry has sibling modules and a dependency tree in its
  // immutable resource directory. Publish a stable wrapper that imports that
  // original main module instead of copying only one file and breaking its
  // relative imports when the app data directory is used as cwd.
  if (basename(source) === 'service.mjs') {
    const mainCandidates = [join(dirname(source), 'entry', 'main.mjs'), join(dirname(source), 'main.mjs')];
    let main: string | undefined;
    for (const candidate of mainCandidates) {
      try { await stat(candidate); main = candidate; break; }
      catch (cause) { if (!(cause && typeof cause === 'object' && 'code' in cause && cause.code === 'ENOENT')) throw cause; }
    }
    try {
      if (main !== undefined) bytes = Buffer.from(`import {createDaemonEnginePorts, runDaemonMain} from ${JSON.stringify(pathToFileURL(main).href)};\nawait runDaemonMain(process.argv.slice(2), createDaemonEnginePorts());\n`);
    } catch (cause) { throw cause; }
  }
  const directory = join(serviceRoot, 'bin');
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
