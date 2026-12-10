import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdir, mkdtemp, rm} from 'node:fs/promises';
import path from 'node:path';
import {DataRuntimeError} from '@research-assistant/data-runtime';
import {SqliteLog} from '@research-assistant/data-runtime/sqlite';
import {AsyncMutex, MutexPoisonedError, MutexUnwind} from '../../src/storage/synchronization.mts';
import {AuthorizeRollback, SqlImmediateFailure} from '../../src/data-interface/sql-immediate/types.mts';
import {executeSql} from '../../src/data-interface/sql-immediate/kernel.mts';
import {DeletionFailure} from '../../src/data-interface/sql-immediate/deletion.mts';
import {QueueEditIntent, QueueEditFailure} from '../../src/data-interface/sql-immediate/queue-edit/types.mts';
import {fixture, conversation, operation, input, model} from './context-prepare-replay-fixture.mts';
import {DataError} from '../../src/data-interface/error.mts';
import {Database} from '../../src/data-interface/database.mts';
import {openFixtureConnection} from '../original/agent/sqlite-fixture-owner.mts';
import {migrate} from '../../src/storage/testing-migrations.mts';

const command = () => new AuthorizeRollback(operation, conversation, {kind: 'note', resourceId: 'synthetic'});
const fork = () => ({child_id: operation, parent_id: conversation, through_turn_id: input, binding: {kind: 'note' as const, resourceId: 'synthetic'}});
const archive = () => ({operation_id: operation, id: conversation, archived: true, expected_watermark: 0n});
const deletion = () => ({request_id: operation, conversation_id: conversation, binding: null, expected_title: 'synthetic', expected_durable_count: 0n, force: false});
const poisoned = (cause: unknown): boolean => cause instanceof MutexPoisonedError;
const projectionFailure = (cause: unknown): boolean => cause instanceof DataError && cause.kind === 'Admission'
  && cause.cause instanceof DataRuntimeError && cause.cause.code === 'data_projection_failed';
function sqlFailure(cause: unknown, kind: string, phase: string): boolean {
  return cause instanceof SqlImmediateFailure && cause.kind === kind && cause.diagnostic()?.phase === phase
    && cause.diagnostic()?.safeCause === 'sql_mutex_poisoned' && cause.diagnostic()?.operationId === operation;
}
async function poison(mutex: AsyncMutex<unknown>): Promise<void> {
  const cause = new MutexUnwind('synthetic Rust unwind');
  await assert.rejects(mutex.run(async () => {throw cause;}), error => error === cause);
}

test('ordinary result rejection releases the mutex without poison', async () => {
  const mutex = new AsyncMutex({count: 0}), cause = new Error('ordinary rejected result');
  await assert.rejects(mutex.run(async () => {throw cause;}), error => error === cause);
  await mutex.run(async value => {value.count++;});
  const lease = mutex.tryAcquire(); assert.ok(lease); assert.equal(lease.value.count, 1); lease.release();
});

test('unwind rejects all queued and future guards without leaking reservations', async () => {
  const mutex = new AsyncMutex(1), held = await mutex.acquire();
  const queued = Array.from({length: 8}, () => mutex.acquire());
  held.poison(); assert.equal(mutex.tryAcquire(), null); held.release();
  for (const wait of queued) await assert.rejects(wait, poisoned);
  await assert.rejects(mutex.acquire(), poisoned); assert.throws(() => mutex.tryAcquire(), poisoned);
});

test('explicit unwind carrier poisons run while preserving the exact thrown object', async () => {
  const mutex = new AsyncMutex(1); await poison(mutex);
  await assert.rejects(mutex.run(async () => 2), poisoned);
});

test('released guards cannot poison a later owner', async () => {
  const mutex = new AsyncMutex(1), old = await mutex.acquire(); old.release(); old.poison();
  assert.equal(await mutex.run(async value => value), 1);
});

test('final destruction waits for the held lease and never clears poison', async () => {
  const value: string[] = [], mutex = new AsyncMutex(value), held = await mutex.acquire(); let destroyed = false;
  const closing = mutex.runForDrop(async actual => {assert.equal(actual, value); destroyed = true; actual.push('closed');});
  await Promise.resolve(); assert.equal(destroyed, false);
  held.poison(); held.release(); await closing;
  assert.deepEqual(value, ['closed']); await assert.rejects(mutex.acquire(), poisoned);
});

test('historical SQL status and queue/deletion observations retain their original poison diagnostics without writes', async t => {
  const f = await fixture(t), before = await f.database.owner?.inspect(); await poison(f.database.raw);
  const reads = [() => f.database.rollbackAuthorizationStatus(command()), () => f.database.forkStatus(fork()),
    () => f.database.renameStatus({operation_id: operation, id: conversation, expected_title: 'synthetic', title: 'next'}),
    () => f.database.archiveStatus(archive()), () => f.database.deletionStatus(deletion())];
  for (const read of reads) await assert.rejects(read(), cause => sqlFailure(cause, 'RecoveryRequired', 'status'));
  const intent = new QueueEditIntent(conversation, operation, 0n, null, {kind: 'context'}, {kind: 'pause'});
  await assert.rejects(f.database.inputQueueEditStatus(intent), cause => cause instanceof QueueEditFailure && cause.kind === 'Storage'
    && sqlFailure(cause.original, 'RecoveryRequired', 'queue-edit-status'));
  await assert.rejects(f.database.deletionReplay(deletion()), cause => cause instanceof DeletionFailure && cause.kind === 'Storage'
    && sqlFailure(cause.original, 'Unavailable', 'delete-replay-lock'));
  assert.deepEqual(await f.database.owner?.inspect(), before);
  assert.equal((await f.sql.get('select count(*) as count from data_sql_operation_receipts'))?.count, 0);
  await assert.rejects(f.database.materialize(), projectionFailure); f.expectRecovery();
});

test('queue writing submission and context start inspections report cached uncertainty on poison', async t => {
  const f = await fixture(t), before = await f.database.owner?.inspect(); await poison(f.database.raw);
  const common = {conversationId: conversation, requestId: operation, contextSnapshotId: input, model: model[0], manuscriptId: input};
  const reads = [
    () => f.database.inspectQueueStart({...common, inputId: input, expectedRevision: 0n, mode: 'deepSeekNonThinking'}),
    () => f.database.inspectWorkspaceStart({...common, compactRevision: null}),
    () => f.database.inspectSubmissionStart({conversationId: conversation, requestId: operation, contextSnapshotId: input, model: model[0]}),
    () => f.database.inspectContextStart({conversationId: conversation, requestId: operation, contextSnapshotId: input, queue: null, resumeQueue: false}),
  ];
  for (const read of reads) {
    const result = await read(); assert.equal(result.kind, 'unconfirmed');
    if (result.kind === 'unconfirmed') {
      assert.equal(result.detail.safeCause, 'sql_mutex_poisoned'); assert.equal(result.detail.operationId, operation);
      assert.equal(result.detail.epoch, before?.accepted.epoch); assert.equal(result.detail.sqlFence, '0');
    }
  }
  assert.deepEqual(await f.database.owner?.inspect(), before);
  await assert.rejects(f.database.materialize(), projectionFailure); f.expectRecovery();
});

for (const edge of ['registration', 'fork', 'archive'] as const) {
  test('write-edge poison blocks its owner before publication: ' + edge, async t => {
    const f = await fixture(t), owner = f.database.owner; assert.ok(owner); f.expectRecovery();
    const materialize = owner.materializeGuard.bind(owner);
    // A real raw-lock holder unwinds after state inspection, before this edge takes SQL.
    const hook = t.mock.method(owner, 'materializeGuard', async (...[action]: Parameters<typeof owner.materializeGuard>) =>
      materialize(async guard => {await poison(f.database.raw); return action(guard);}));
    const action = edge === 'registration' ? f.database.authorizeRollback(command())
      : edge === 'fork' ? f.database.forkReplay(fork()) : f.database.archiveReplay(archive());
    const phase = edge === 'registration' ? 'sql-lock' : edge + '-replay-lock';
    try {await assert.rejects(action, cause => sqlFailure(cause, 'RecoveryRequired', phase));} finally {hook.mock.restore();}
    assert.equal((await f.database.owner?.inspect())?.blocked, true); assert.equal(f.sql.inTransaction, false);
    assert.equal((await f.sql.get('select count(*) as count from data_sql_operation_receipts'))?.count, 0);
  });
}

test('unexpected transaction unwind poisons the mutex and preserves its uncommitted outcome until physical close', async t => {
  const f = await fixture(t), cause = new Error('synthetic private panic payload'); f.expectRecovery();
  await assert.rejects(executeSql(f.database, operation, async connection => {
    await connection.run("update agent_conversations set title='uncommitted' where id=?1", conversation); throw cause;
  }), value => value === cause);
  assert.equal(f.sql.inTransaction, true); await assert.rejects(f.database.raw.acquire(), poisoned);
  await assert.rejects(f.database.rollbackAuthorizationStatus(command()), value => sqlFailure(value, 'RecoveryRequired', 'status'));
  await f.reopen();
  assert.equal((await f.sql.get('select title from agent_conversations where id=?1', conversation))?.title, 'synthetic independent context');
  assert.equal((await f.database.rollbackAuthorizationStatus(command())).kind, 'noSqlReceipt');
});

test('final close preserves poisoned projection failure while releasing confirmed handles for a fresh owner', async t => {
  const parent = path.resolve('.tmp/tests/sql-mutex-poison'); await mkdir(parent, {recursive: true});
  const directory = await mkdtemp(path.join(parent, 'close-')), filename = path.join(directory, 'data.sqlite'), logfile = path.join(directory, 'log.sqlite');
  const sql = await openFixtureConnection(filename); await migrate(sql); const database = await Database.open(sql, logfile);
  t.after(async () => {try {if (sql.open) await sql.close(); await database.owner?.close(false);} finally {await rm(directory, {recursive: true, force: true});}});
  const before = await database.owner?.inspect(); await poison(database.raw);
  await assert.rejects(database.close(), projectionFailure); assert.equal(sql.open, false);
  await assert.rejects(database.raw.acquire(), poisoned);
  const reopenedSql = await openFixtureConnection(filename), reopened = await Database.open(reopenedSql, logfile);
  try {assert.deepEqual(await reopened.owner?.inspect(), before);} finally {await reopened.close();}
});

test('unknown physical close after poison retains log exclusion and both original causes', async t => {
  const parent = path.resolve('.tmp/tests/sql-mutex-poison'); await mkdir(parent, {recursive: true});
  const directory = await mkdtemp(path.join(parent, 'unknown-close-')), filename = path.join(directory, 'data.sqlite'), logfile = path.join(directory, 'log.sqlite');
  const sql = await openFixtureConnection(filename); await migrate(sql); const database = await Database.open(sql, logfile);
  t.after(async () => {try {if (sql.open) await sql.close(); await database.owner?.close(false);} finally {await rm(directory, {recursive: true, force: true});}});
  const before = await database.owner?.inspect(); assert.ok(before); await poison(database.raw);
  const original = new Error('synthetic SQL closure unknown'), close = t.mock.method(sql, 'close', async () => {throw original;});
  try {
    await assert.rejects(database.close(), cause => {
      assert.ok(cause instanceof DataError); assert.ok(cause.cause instanceof AggregateError);
      const failures: unknown[] = cause.cause.errors; assert.equal(failures.length, 2);
      assert.ok(projectionFailure(failures[0]));
      assert.ok(failures[1] instanceof DataError && failures[1].kind === 'Sql' && failures[1].cause === original);
      return true;
    });
    await assert.rejects(SqliteLog.open(logfile, {epoch: before.accepted.epoch}), cause => cause instanceof DataRuntimeError && cause.code === 'data_log_open_failed');
    await assert.rejects(database.raw.acquire(), poisoned);
  } finally {close.mock.restore();}
});
