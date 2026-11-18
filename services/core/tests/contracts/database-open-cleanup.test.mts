import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp, mkdir, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {test, type TestContext} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import {Coordinator, DataRuntimeError} from '@research-assistant/data-runtime';
import {SqliteLog} from '@research-assistant/data-runtime/sqlite';
import {Database} from '../../src/data-interface/database.mts';
import {DataError} from '../../src/data-interface/error.mts';
import {SqlProjector} from '../../src/data-interface/journal.mts';
import {AsyncMutex} from '../../src/storage/synchronization.mts';

async function fixture(t: TestContext) {
  const temporary = fileURLToPath(new URL('../../../../.tmp/', import.meta.url));
  await mkdir(temporary, {recursive: true});
  const directory = await mkdtemp(join(temporary, 'database-open-'));
  const filename = join(directory, 'data.sqlite'), logPath = join(directory, 'log.sqlite');
  const sql = await sqlite3.open(filename);
  const connections = [sql];
  // Minimal synthetic projection, not a deployed-schema upgrade fixture.
  await sql.exec(`create table data_runtime_state(singleton primary key, schema_version, epoch, materialized_position, bootstrap_state);
    create table data_projection_control(singleton primary key, coalesce_text);
    insert into data_projection_control values(1,0);
    create table fixture_data(value); insert into fixture_data values('原始资料');`);
  const logs: SqliteLog[] = [];
  const open = SqliteLog.open;
  const capture = t.mock.method(SqliteLog, 'open', async (...args: Parameters<typeof open>) => {
    const log = await open.apply(SqliteLog, args); logs.push(log); return log;
  });
  t.after(async () => {
    capture.mock.restore();
    for (const connection of connections) if (connection.open) await connection.close();
    for (const log of logs) await log.close();
    await rm(directory, {recursive: true, force: true});
  });
  async function seed() {
    const owner = await Database.open(sql, logPath);
    const epoch = (await sql.get('select epoch from data_runtime_state'))?.epoch;
    assert.equal(typeof epoch, 'string');
    await owner.close();
    assert.ok(typeof epoch === 'string');
    const next = await sqlite3.open(filename);
    connections.push(next);
    return {sql: next, epoch};
  }
  return {sql, filename, logPath, logs, seed};
}

async function verifyReopen(filename: string, logPath: string, repair?: string) {
  const sql = await sqlite3.open(filename);
  try {
    assert.equal((await sql.get('select value from fixture_data'))?.value, '原始资料');
    const before = await sql.get('select epoch,bootstrap_state from data_runtime_state');
    if (repair) await sql.exec(repair);
    const owner = await Database.open(sql, logPath);
    try {
      assert.equal((await sql.get('select epoch from data_runtime_state'))?.epoch, before?.epoch);
    } finally {await owner.close();}
    return before;
  } finally {if (sql.open) await sql.close();}
}

test('post-open pair rejection releases a newly created log and preserves the pair for repair', async t => {
  const {sql, filename, logPath} = await fixture(t);
  await sql.exec('update data_projection_control set coalesce_text=1');
  await assert.rejects(Database.open(sql, logPath), cause => cause instanceof DataError && cause.kind === 'Pair' && /unfinished projection control/u.test(cause.message));
  assert.equal(sql.open, false);
  const before = await verifyReopen(filename, logPath, 'update data_projection_control set coalesce_text=0');
  assert.equal(before?.bootstrap_state, 'ready');
});

test('bootstrap publication failure closes the new log while retaining the preparing epoch', async t => {
  const {sql, filename, logPath} = await fixture(t);
  const original = new Error('synthetic bootstrap publication failure');
  const run = sql.run;
  const fail = t.mock.method(sql, 'run', async (...args: Parameters<typeof run>) => {
    if (args[0].startsWith('update data_runtime_state set bootstrap_state')) throw original;
    return run.apply(sql, args);
  });
  try {await assert.rejects(Database.open(sql, logPath), cause => cause === original);}
  finally {fail.mock.restore();}
  assert.equal(sql.open, false);
  const before = await verifyReopen(filename, logPath);
  assert.equal(before?.bootstrap_state, 'preparing');
});

test('a mismatched supplied log is released without changing the original SQL epoch', async t => {
  const item = await fixture(t), {sql, epoch} = await item.seed();
  const otherPath = join(item.filename, '..', 'other-log.sqlite'), otherEpoch = randomUUID();
  const locked = await SqliteLog.open(otherPath, {epoch: otherEpoch, initialize: 'fresh'});
  await assert.rejects(Database.open(sql, item.logPath, locked), cause => cause instanceof DataError && cause.kind === 'Pair' && /startup log epoch changed/u.test(cause.message));
  assert.equal(sql.open, false);
  const reopened = await SqliteLog.open(otherPath, {epoch: otherEpoch}); await reopened.close();
  const before = await verifyReopen(item.filename, item.logPath);
  assert.equal(before?.epoch, epoch);
});

for (const stage of ['registration', 'pragma'] as const) {
  test(`${stage} failure releases the consumed SQL connection and prelocked log`, async t => {
    const item = await fixture(t), {sql, epoch} = await item.seed();
    const locked = await SqliteLog.open(item.logPath, {epoch});
    const original = new Error(`synthetic ${stage} failure`);
    const fail = stage === 'registration'
      ? t.mock.method(sql, 'function', () => {throw original;})
      : t.mock.method(sql, 'exec', async () => {throw original;});
    try {await assert.rejects(Database.open(sql, item.logPath, locked), cause => cause === original);}
    finally {fail.mock.restore();}
    assert.equal(sql.open, false);
    const reopened = await SqliteLog.open(item.logPath, {epoch}); await reopened.close();
    await verifyReopen(item.filename, item.logPath);
  });
}

test('coordinator rejection closes SQL before releasing the supplied log', async t => {
  const item = await fixture(t), {sql, epoch} = await item.seed();
  await sql.exec('update data_runtime_state set materialized_position=1');
  const locked = await SqliteLog.open(item.logPath, {epoch});
  const close = locked.close.bind(locked), sqlOpenWhenReleased: boolean[] = [];
  const observe = t.mock.method(locked, 'close', async () => {sqlOpenWhenReleased.push(sql.open); await close();});
  try {
    await assert.rejects(Database.open(sql, item.logPath, locked), cause => cause instanceof DataError && cause.kind === 'Admission' && cause.cause instanceof DataRuntimeError && cause.cause.code === 'data_invalid_pairing');
    assert.deepEqual(sqlOpenWhenReleased, [false]);
  } finally {observe.mock.restore();}
  assert.equal(sql.open, false);
  await verifyReopen(item.filename, item.logPath, 'update data_runtime_state set materialized_position=0');
});

test('unknown SQL close preserves startup diagnostics and retains log exclusion', async t => {
  const item = await fixture(t), {sql, epoch} = await item.seed();
  await sql.exec('update data_runtime_state set materialized_position=1');
  const locked = await SqliteLog.open(item.logPath, {epoch});
  const original = new Error('synthetic SQL close result unknown');
  const fail = t.mock.method(sql, 'close', async () => {throw original;});
  try {
    await assert.rejects(Database.open(sql, item.logPath, locked), cause => {
      assert.ok(cause instanceof DataError);
      assert.match(cause.message, /DATA_RUNTIME_OPEN_CLEANUP_FAILED/u);
      assert.ok(cause.cause instanceof AggregateError);
      const errors: unknown[] = cause.cause.errors;
      assert.equal(errors.length, 2);
      assert.ok(errors[0] instanceof DataError && errors[0].cause instanceof DataRuntimeError && errors[0].cause.code === 'data_invalid_pairing');
      assert.equal(errors[1], original);
      return true;
    });
    assert.equal(sql.open, true);
    await assert.rejects(SqliteLog.open(item.logPath, {epoch}), cause => cause instanceof DataRuntimeError && cause.underlyingCode === 'SQLITE_BUSY');
  } finally {fail.mock.restore();}
});

test('pair rejection and log close failure retain both original causes after SQL closure', async t => {
  const item = await fixture(t), {sql, epoch} = await item.seed();
  await sql.exec('update data_projection_control set coalesce_text=1');
  const locked = await SqliteLog.open(item.logPath, {epoch});
  const original = new Error('synthetic log close result unknown');
  const fail = t.mock.method(locked, 'close', async () => {throw original;});
  try {
    await assert.rejects(Database.open(sql, item.logPath, locked), cause => {
      assert.ok(cause instanceof DataError && cause.cause instanceof AggregateError);
      assert.match(cause.message, /DATA_RUNTIME_OPEN_CLEANUP_FAILED/u);
      const errors: unknown[] = cause.cause.errors;
      assert.equal(errors.length, 2);
      assert.ok(errors[0] instanceof DataError && errors[0].kind === 'Pair');
      assert.equal(errors[1], original);
      return true;
    });
    assert.equal(sql.open, false);
    await assert.rejects(SqliteLog.open(item.logPath, {epoch}), cause => cause instanceof DataRuntimeError && cause.underlyingCode === 'SQLITE_BUSY');
  } finally {fail.mock.restore();}
});

for (const ownership of ['coordinator', 'caller'] as const) {
  test(`coordinator startup failure honors ${ownership} cleanup ownership`, async t => {
    const item = await fixture(t), {sql, epoch} = await item.seed();
    const log = await SqliteLog.open(item.logPath, {epoch});
    const projector = new SqlProjector(new AsyncMutex(sql));
    const original = new Error('synthetic projector state read failure');
    t.mock.method(projector, 'state', async () => {throw original;});
    await assert.rejects(Coordinator.openObserved(log, projector, {}, undefined, ownership), cause => cause === original);
    if (ownership === 'caller') {
      await assert.rejects(SqliteLog.open(item.logPath, {epoch}), cause => cause instanceof DataRuntimeError && cause.underlyingCode === 'SQLITE_BUSY');
      await sql.close(); await log.close();
    }
    const reopened = await SqliteLog.open(item.logPath, {epoch}); await reopened.close();
  });
}

test('default coordinator cleanup retains both initialization and log close failure', async t => {
  const item = await fixture(t), {sql, epoch} = await item.seed();
  const log = await SqliteLog.open(item.logPath, {epoch});
  const projector = new SqlProjector(new AsyncMutex(sql));
  const original = new Error('synthetic projector state read failure'), cleanup = new Error('synthetic log close failure');
  t.mock.method(projector, 'state', async () => {throw original;});
  const fail = t.mock.method(log, 'close', async () => {throw cleanup;});
  try {
    await assert.rejects(Coordinator.open(log, projector), cause => {
      assert.ok(cause instanceof DataRuntimeError && cause.code === 'data_open_cleanup_failed');
      assert.ok(cause.cause instanceof AggregateError);
      assert.deepEqual(cause.cause.errors, [original, cleanup]);
      return true;
    });
    await assert.rejects(SqliteLog.open(item.logPath, {epoch}), cause => cause instanceof DataRuntimeError && cause.underlyingCode === 'SQLITE_BUSY');
  } finally {fail.mock.restore();}
});
