import assert from 'node:assert/strict';
import {readFile, writeFile, readdir} from 'node:fs/promises';
import path from 'node:path';
import {test} from 'node:test';
import {atomicCreate, atomicWriteWith} from '../../src/scoped-text-files/atomic.mts';
import {validateDirectory, removeDirectory} from '../../src/scoped-text-files/directories.mts';
import {TextFileError} from '../../src/scoped-text-files.mts';
import {temporaryDirectory} from '../original/platform/service-original-fixture.mts';

test('exclusive create preserves occupied bytes and cleans its temporary file', async t => {
  const root = await temporaryDirectory(t), filename = path.join(root, 'synthetic.txt');
  await atomicCreate(filename, Buffer.from('original'));
  await assert.rejects(atomicCreate(filename, Buffer.from('replacement')), cause => cause instanceof TextFileError && cause.kind === 'FileConflict');
  assert.equal(await readFile(filename, 'utf8'), 'original');
  assert.deepEqual(await readdir(root), ['synthetic.txt']);
});

test('failed staged write preserves the original failure and missing directory cleanup stays idempotent', async t => {
  const root = await temporaryDirectory(t), filename = path.join(root, 'synthetic.txt');
  await writeFile(filename, 'original');
  const failure = new Error('synthetic write failure');
  await assert.rejects(atomicWriteWith(filename, Buffer.from('replacement'), async staged => {
    await writeFile(staged, 'partial'); throw failure;
  }), cause => cause instanceof TextFileError && cause.kind === 'Io' && cause.cause === failure);
  assert.equal(await readFile(filename, 'utf8'), 'original');
  assert.deepEqual(await readdir(root), ['synthetic.txt']);
  const missing = path.join(root, 'missing');
  await validateDirectory(root, missing);
  await removeDirectory(missing); await removeDirectory(missing);
});
