/** Original real lock contention deadlines, not a single event-loop sample. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {acquireStartLock} from '../../../src/docling/launcher.mts';
import {prepareExecutable} from '../../../src/docling/executable.mts';
import {createPrivateDirectory} from '../../../src/docling/private-directory.mts';
import {FileLock} from '../../../src/docling/file-lock.mts';

async function remainsPending<Value>(pending: Promise<Value>, milliseconds: number): Promise<void> {
  const controller = new AbortController();
  try {
    assert.equal(await Promise.race([pending.then(() => 'settled'), delay(milliseconds, 'timeout', {signal: controller.signal})]), 'timeout');
  } finally {controller.abort();}
}
async function completesWithin<Value>(pending: Promise<Value>, milliseconds: number): Promise<Value> {
  const controller = new AbortController();
  try {
    return await Promise.race([pending, delay(milliseconds, undefined, {signal: controller.signal}).then(() => {throw new Error('second client obtains lock timeout');})]);
  } finally {controller.abort();}
}

test('startup_lock_serializes_concurrent_clients', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'research-assistant-docling-test-'));
  t.after(() => rm(directory, {recursive: true, force: true}));
  const lockPath = join(directory, 'start.lock');
  const first = await acquireStartLock(lockPath);
  const second = acquireStartLock(lockPath);
  try {await remainsPending(second, 50);} finally {await first.close();}
  const secondLock = await completesWithin(second, 1000);
  await secondLock.close();
});

test('model_instances_share_the_publication_lock', async t => {
  const root = await mkdtemp(join(tmpdir(), 'docling-executable-original-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  const source = join(root, 'daemon'); await writeFile(source, Buffer.from('server'));
  const directory = join(root, 'bin'); await createPrivateDirectory(directory);
  const lock = await FileLock.acquire(join(directory, 'publish.lock'), 'exclusive');
  const publishing = prepareExecutable(source, root);
  try {await remainsPending(publishing, 50);} finally {await lock.close();}
  assert.equal(await publishing, join(directory, 'daemon'));
});
