/** Complete six original process-reader tests; real cancellation/disposal required. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {setImmediate as yieldNow} from 'node:timers/promises';
import {readMessage, readerClosed} from '../../../../src/ai/codex-app-server/process-reader.mts';
import {bridge, channel, timeout, errorIs, assertTemporary, requestStarted} from './bridge-fixture.mts';

test('obsolete_reader_cannot_revoke_or_drain_replacement_process', async t => {
  const old = randomUUID(), current = randomUUID(), manager = bridge(current); t.after(() => manager[Symbol.asyncDispose]());
  const epoch = manager.authEpoch.borrow(), notifications = manager.notifications.subscribe(), response = channel();
  const notification = notifications.next();
  t.after(() => notifications[Symbol.asyncDispose]());
  manager.pending.set(7n, response.sender);
  assert.equal(await readMessage(manager, old, {id: 7, result: 'stale'}), false);
  assert.equal(await readMessage(manager, old, {method: 'account/updated'}), false);
  await readerClosed(manager, old);
  assert.equal(manager.process.initialized, true); assert.equal(manager.authEpoch.borrow(), epoch);
  assert.equal(response.tryRecv(), 'Empty');
  // Observe the actual receiver from before the obsolete reader calls. Once
  // those calls settle, close it: any stale delivery would have returned data.
  await notifications[Symbol.asyncDispose]();
  assert.equal((await notification).done, true, 'original obsolete-reader notification queue stays empty');
  assert.equal(await readMessage(manager, current, {id: 7, result: 'current'}), true);
  assert.equal(await response.promise, 'current');
});

test('current_reader_eof_fails_requests_and_revokes_once', async t => {
  const current = randomUUID(), manager = bridge(current); t.after(() => manager[Symbol.asyncDispose]());
  const originalEpoch = manager.authEpoch.borrow(), response = channel(); manager.pending.set(7n, response.sender);
  await readerClosed(manager, current); assertTemporary(await response.outcome);
  assert.equal(manager.process.initialized, false); const revokedEpoch = manager.authEpoch.borrow();
  assert.notEqual(originalEpoch, revokedEpoch); await readerClosed(manager, current); assert.equal(manager.authEpoch.borrow(), revokedEpoch);
});

test('stop_invalidates_reader_before_delayed_eof', async t => {
  const current = randomUUID(), manager = bridge(current); t.after(() => manager[Symbol.asyncDispose]());
  const response = channel(); manager.pending.set(7n, response.sender); await manager.stop();
  assertTemporary(await response.outcome); const epoch = manager.authEpoch.borrow();
  await readerClosed(manager, current); assert.equal(manager.authEpoch.borrow(), epoch);
});

test('cancel_during_write_wait_removes_only_its_request', async t => {
  const manager = bridge(randomUUID()); t.after(() => manager[Symbol.asyncDispose]());
  const other = channel(); manager.pending.set(99n, other.sender);
  const blockedWrite = await manager.processLock.lock();
  try {
    const owner = new AbortController();
    const request = requestStarted(manager, 'test', null, 30_000, owner.signal);
    const cancelled = assert.rejects(request, error => error instanceof Error && error.name === 'AbortError');
    await Promise.race([request.then(() => assert.fail('original future must remain pending')), yieldNow()]);
    assert.equal(manager.pending.size, 2);
    owner.abort(); await cancelled;
    assert.equal(manager.pending.size, 1); assert.equal(manager.pending.has(99n), true);
  } finally {await blockedWrite[Symbol.asyncDispose]();}
});

test('write_failure_releases_request_registration', async t => {
  const manager = bridge(randomUUID()); t.after(() => manager[Symbol.asyncDispose]());
  await assert.rejects(requestStarted(manager, 'test', null, 30_000), error => errorIs(error, 'TemporaryUnavailable'));
  assert.equal(manager.pending.size, 0);
});

test('cancellation_after_pipe_write_releases_waiter', {skip: process.platform === 'win32'}, async t => {
  const manager = bridge(randomUUID()); t.after(() => manager[Symbol.asyncDispose]());
  // Original /bin/cat really echoes bytes; no reader is attached to dispatch an
  // RPC reply. Kill/wait stays on the same manager's actual child ownership.
  const child = spawn('/bin/cat', [], {stdio: 'pipe'}); await once(child, 'spawn');
  const stdout = child.stdout;
  {await using lock = await manager.processLock.lock(); manager.process.stdin = child.stdin; manager.process.child = child;}
  const owner = new AbortController(), request = requestStarted(manager, 'test', null, 30_000, owner.signal);
  const cancelled = assert.rejects(request, error => error instanceof Error && error.name === 'AbortError');
  const output = createInterface({input: stdout, crlfDelay: Infinity}); t.after(() => output.close());
  const line = await timeout(5000, output[Symbol.asyncIterator]().next());
  assert.ok(!line.done && line.value.includes('test')); assert.equal(manager.pending.size, 1);
  owner.abort(); await cancelled; assert.equal(manager.pending.size, 0);
  await assert.rejects(requestStarted(manager, 'test', null, 20), error => errorIs(error, 'Timeout'));
  assert.equal(manager.pending.size, 0); await manager.stop();
});
