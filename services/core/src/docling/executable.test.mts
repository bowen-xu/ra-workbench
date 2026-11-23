import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, open, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { prepareExecutable } from './executable.mts';
import { FileLock } from './file-lock.mts';
import { createPrivateDirectory } from './private-directory.mts';

test('server updates keep one path and preserve open executables', async t => {
  const root = await mkdtemp(join(tmpdir(), 'docling-executable-')); t.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, 'daemon'), serviceRoot = join(root, 'service'); await writeFile(source, 'first');
  const first = await prepareExecutable(source, serviceRoot), previous = await open(first, 'r'); t.after(() => previous.close());
  assert.equal(first, join(serviceRoot, 'bin', 'daemon')); assert.equal(first, await prepareExecutable(source, serviceRoot));
  if (process.platform !== 'win32') { assert.notEqual((await stat(source)).ino, (await stat(first)).ino); assert.equal((await stat(first)).mode & 0o777, 0o755); }
  await writeFile(source, 'second'); const second = await prepareExecutable(source, serviceRoot); assert.equal(first, second);
  assert.equal(await previous.readFile('utf8'), 'first'); assert.equal(await readFile(second, 'utf8'), 'second');
  await assert.rejects(stat(join(serviceRoot, 'executables')), { code: 'ENOENT' });
});
test('identical server is untouched and damaged copy is repaired', async t => {
  const root = await mkdtemp(join(tmpdir(), 'docling-executable-')); t.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, 'daemon'); await writeFile(source, 'first'); const executable = await prepareExecutable(source, root);
  const inode = (await stat(executable)).ino; await prepareExecutable(source, root);
  if (process.platform !== 'win32') assert.equal((await stat(executable)).ino, inode);
  await writeFile(executable, 'damaged'); assert.equal(await prepareExecutable(source, root), executable); assert.equal(await readFile(executable, 'utf8'), 'first');
});
test('model instances share publication lock', async t => {
  const root = await mkdtemp(join(tmpdir(), 'docling-executable-')); t.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, 'daemon'); await writeFile(source, 'server'); const directory = join(root, 'bin'); await createPrivateDirectory(directory);
  const lock = await FileLock.acquire(join(directory, 'publish.lock'), 'exclusive'); let completed = false;
  const publishing = prepareExecutable(source, root).then(path => { completed = true; return path; });
  await new Promise<void>(resolve => setImmediate(resolve)); assert.equal(completed, false); await lock.close();
  assert.equal(await publishing, join(directory, 'daemon'));
});
test('bundled Docling entry publishes a stable wrapper that retains sibling modules', async t => {
  const root = await mkdtemp(join(tmpdir(), 'docling-executable-')); t.after(() => rm(root, { recursive: true, force: true }));
  const bundle = join(root, 'docling'); await mkdir(bundle, {recursive: true});
  const main = join(bundle, 'main.mjs'), source = join(bundle, 'service.mjs'); await writeFile(main, 'export function createDaemonEnginePorts(){}; export async function runDaemonMain(){}'); await writeFile(source, 'bundle-entry');
  const executable = await prepareExecutable(source, join(root, 'service')), wrapper = await readFile(executable, 'utf8');
  assert.match(wrapper, new RegExp(`from ${JSON.stringify(pathToFileURL(main).href).replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}`));
  assert.match(wrapper, /runDaemonMain\(process\.argv\.slice\(2\)/u);
});
