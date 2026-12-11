// Original refs: src/log/tests/preparing.rs. Exercises real Raft Engine preparing recovery and preserves foreign bytes.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdir, mkdtemp, access, writeFile, readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {RaftLog} from '../../packages/data-runtime/src/raft-log.mts';

const root = fileURLToPath(new URL('../../.tmp/stages-3/original-preparing/', import.meta.url));
await mkdir(root, {recursive: true});
async function logDir() {return path.join(await mkdtemp(path.join(root, 'case-')), 'data-log');}

test('only_preparing_may_initialize_metadata_after_the_empty_engine_was_created', async () => {
  const dir = await logDir(); await mkdir(dir, {recursive: true});
  const epoch = randomUUID();
  await assert.rejects(RaftLog.open(dir, {epoch}));
  const log = await RaftLog.open(dir, {epoch, initialize: 'preparing'});
  assert.equal((await log.head()).epoch, epoch);
  assert.equal((await log.head()).position, 0n);
  await log.close();
  const reopened = await RaftLog.open(dir, {epoch});
  assert.equal((await reopened.head()).epoch, epoch);
  await reopened.close();
});

test('preparing_refuses_nonempty_engine_without_metadata_and_preserves_its_data', async () => {
  const dir = await logDir(); await mkdir(dir, {recursive: true});
  const foreignFile = path.join(dir, '0000000000000001.raftlog');
  await writeFile(foreignFile, 'foreign-data');
  await assert.rejects(RaftLog.open(dir, {epoch: randomUUID(), initialize: 'preparing'}));
  assert.equal(await readFile(foreignFile, 'utf8'), 'foreign-data');
});

test('preparing_refuses_an_already_accepted_business_prefix_and_a_nil_epoch', async () => {
  const dir = await logDir(); const epoch = randomUUID();
  const log = await RaftLog.open(dir, {epoch, initialize: 'fresh'});
  await log.append(1n, Buffer.from('accepted-record'), false);
  await log.close();
  await assert.rejects(RaftLog.open(dir, {epoch, initialize: 'preparing'}));
  const reopened = await RaftLog.open(dir, {epoch});
  assert.deepEqual((await reopened.readRange(1n, 1, 100))[0]?.payload, Buffer.from('accepted-record'));
  await reopened.close();
  const missing = path.join(path.dirname(dir), 'never-created-raft');
  await assert.rejects(RaftLog.open(missing, {epoch: '00000000-0000-0000-0000-000000000000', initialize: 'preparing'}));
  await assert.rejects(access(missing));
});
