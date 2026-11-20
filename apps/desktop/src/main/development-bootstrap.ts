import {realpath} from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

/** Only the disposable development bundle can delegate to an owned generation. */
export async function startDevelopmentSnapshot(applicationRoot: string, selected: string | undefined): Promise<void> {
  if (selected === undefined || !path.isAbsolute(selected)) throw new Error('DESKTOP_DEV_GENERATION_REQUIRED');
  const workspace = path.resolve(applicationRoot, '../../../../..');
  const expected = path.join(workspace, '.tmp/Research Assistant Dev.app/Contents/Resources/app');
  if (await realpath(applicationRoot) !== expected) throw new Error('DESKTOP_DEV_BOOTSTRAP_PATH_INVALID');
  const root = await realpath(path.join(workspace, '.tmp/desktop-development/generations'));
  const generation = await realpath(selected);
  if (!generation.startsWith(root + path.sep)) throw new Error('DESKTOP_DEV_GENERATION_DENIED');
  const entry: unknown = await import(pathToFileURL(path.join(generation, 'apps/desktop/src/main/development-entry.js')).href);
  if (entry === null || typeof entry !== 'object' || !('startDevelopmentDesktop' in entry) || typeof entry.startDevelopmentDesktop !== 'function') throw new Error('DESKTOP_DEV_ENTRY_INVALID');
  await entry.startDevelopmentDesktop(generation);
}
