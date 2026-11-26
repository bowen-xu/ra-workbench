import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp, mkdir, readFile, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {beginPendingDirectory, confirmDirectory, confirmPendingDirectory, installDirectory, recoverDirectory, rollbackDirectory} from './updater-install-transaction.ts';

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ra-updater-')); const current = path.join(root, 'current'), candidate = path.join(root, 'candidate'), backup = path.join(root, 'backup');
  await mkdir(current); await mkdir(candidate); await writeFile(path.join(current, 'version'), 'old'); await writeFile(path.join(candidate, 'version'), 'new');
  return {root, current, candidate, backup};
}

test('directory install retains the old app until confirmation', async t => {
  const f = await fixture(); t.after(async () => {await import('node:fs/promises').then(fs => fs.rm(f.root, {recursive: true, force: true}));});
  const receipt = await installDirectory(f); assert.equal(await readFile(path.join(f.current, 'version'), 'utf8'), 'new'); assert.equal(await readFile(path.join(f.backup, 'version'), 'utf8'), 'old');
  await confirmDirectory(receipt); await assert.rejects(readFile(path.join(f.backup, 'version')));
});

test('rollback restores the retained app and removes the failed candidate', async t => {
  const f = await fixture(); t.after(async () => {await import('node:fs/promises').then(fs => fs.rm(f.root, {recursive: true, force: true}));});
  const receipt = await installDirectory(f); await rollbackDirectory(receipt); assert.equal(await readFile(path.join(f.current, 'version'), 'utf8'), 'old'); await assert.rejects(readFile(path.join(f.backup, 'version')));
});

test('recovery rolls back a journal left after the swap', async t => {
  const f = await fixture(); t.after(async () => {await import('node:fs/promises').then(fs => fs.rm(f.root, {recursive: true, force: true}));});
  const receipt = await installDirectory(f); const result = await recoverDirectory(f.root); assert.equal(result, 'rolledBack'); assert.equal(await readFile(path.join(f.current, 'version'), 'utf8'), 'old');
  assert.equal(receipt.root, f.root);
});

test('a pending swap is marked before startup and confirmed after the boundary', async t => {
  const f = await fixture(); t.after(async () => {await import('node:fs/promises').then(fs => fs.rm(f.root, {recursive: true, force: true}));});
  await installDirectory(f);
  assert.equal(await beginPendingDirectory(f.root), 'marked');
  assert.equal(JSON.parse(await readFile(path.join(f.root, '.update-install.json'), 'utf8')).phase, 'launching');
  assert.equal(await confirmPendingDirectory(f.root), true);
  await assert.rejects(readFile(path.join(f.root, '.update-install.json')));
  await assert.rejects(readFile(path.join(f.backup, 'version')));
  assert.equal(await readFile(path.join(f.current, 'version'), 'utf8'), 'new');
});

test('a second launch after an interrupted pending startup rolls back', async t => {
  const f = await fixture(); t.after(async () => {await import('node:fs/promises').then(fs => fs.rm(f.root, {recursive: true, force: true}));});
  await installDirectory(f); assert.equal(await beginPendingDirectory(f.root), 'marked');
  assert.equal(await beginPendingDirectory(f.root), 'rolledBack');
  assert.equal(await readFile(path.join(f.current, 'version'), 'utf8'), 'old');
  await assert.rejects(readFile(path.join(f.backup, 'version')));
});
