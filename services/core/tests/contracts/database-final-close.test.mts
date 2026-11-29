import assert from 'node:assert/strict';
import {mkdtemp, mkdir, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {test, type TestContext} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import {DataRuntimeError} from '@research-assistant/data-runtime';
import {SqliteLog} from '@research-assistant/data-runtime/sqlite';
import {Database, type DatabaseGuard} from '../../src/data-interface/database.mts';
import {DataError} from '../../src/data-interface/error.mts';
import {confirmAppQuit, type QuitOwners, type QuitPlatform} from '../../src/app/desktop-lifecycle.mts';

async function fixture(t: TestContext, paired = true) {
  const temporary = fileURLToPath(new URL('../../../../.tmp/', import.meta.url));
  await mkdir(temporary, {recursive: true});
  const directory = await mkdtemp(join(temporary, 'database-close-'));
  const filename = join(directory, 'data.sqlite'), log = join(directory, 'log.sqlite');
  const sql = await sqlite3.open(filename);
  // Synthetic coordinator projection, not an original schema upgrade fixture.
  await sql.exec(`create table data_runtime_state(singleton primary key, schema_version, epoch, materialized_position, bootstrap_state);
    create table data_projection_control(singleton primary key, coalesce_text);
    insert into data_projection_control values(1,0);
    create table fixture_data(value); insert into fixture_data values('原始资料');`);
  const database = paired ? await Database.open(sql, log) : Database.forCompatibilityFixture(sql);
  t.after(async () => {
    try {await database.owner?.close(false);}
    finally {
      try {await sql.close();} catch {/* Test may already have closed this physical handle. */}
      await rm(directory, {recursive: true, force: true});
    }
  });
  return {database, sql, filename, log};
}
const unavailable = (cause: unknown): boolean => cause instanceof DataError && cause.code === 'DATA_RUNTIME_UNAVAILABLE';

test('final close waits for admitted guards, rejects new work and permits paired reopen', async t => {
  const {database, sql, filename, log} = await fixture(t);
  const first = await database.lock();
  const epoch = (await first.raw.get('select epoch from data_runtime_state'))?.epoch;
  const queued = database.lock();
  let next: DatabaseGuard | undefined;
  try {
    const closing = database.close();
    assert.equal(database.close(), closing);
    assert.equal(database[Symbol.asyncDispose](), closing);
    let complete = false;
    const completed = closing.then(() => {complete = true;});
    await assert.rejects(database.lock(), unavailable);
    await assert.rejects(database.write({schema_version: 1, conversation_id: 'fixture', batch_id: 'fixture', expected_count: 0n, events: [], new_title: null, accepted_at_ms: 0n}, {mode: 'automatic', durability: 'process'}), unavailable);
    await first.close();
    next = await queued;
    assert.equal(complete, false);
    assert.equal((await next.raw.get('select value from fixture_data'))?.value, '原始资料');
    await next.close(); next = undefined;
    await completed;
    assert.equal(complete, true);
    await assert.rejects(sql.get('select 1'), /closed|misuse/iu);
    const reopenedSql = await sqlite3.open(filename);
    const reopened = await Database.open(reopenedSql, log);
    try {
      await reopened.withGuard(async guard => {
        assert.equal((await guard.raw.get('select epoch from data_runtime_state'))?.epoch, epoch);
        assert.equal((await guard.raw.get('select value from fixture_data'))?.value, '原始资料');
      });
    } finally {await reopened.close();}
  } finally {
    await first.close();
    next ??= await queued;
    await next.close();
  }
});

test('await using closes an unpaired compatibility owner after an exceptional scope', async t => {
  const {database, sql} = await fixture(t, false);
  const original = new Error('synthetic callback failure');
  await assert.rejects(async () => {
    await using owned = database;
    await owned.withGuard(async guard => assert.equal((await guard.raw.get('select value from fixture_data'))?.value, '原始资料'));
    throw original;
  }, cause => cause === original);
  await assert.rejects(database.lock(), unavailable);
  await assert.rejects(sql.get('select 1'), /closed|misuse/iu);
});

test('recovery failure remains visible while known SQL closure releases the old log lock', async t => {
  const {database, sql, log} = await fixture(t);
  const guard = await database.lock();
  const epoch = (await guard.raw.get('select epoch from data_runtime_state'))?.epoch;
  assert.equal(typeof epoch, 'string');
  guard.requireRecovery(); await guard.close();
  const closing = database.close();
  await assert.rejects(closing, cause => cause instanceof DataError && cause.kind === 'Admission' && cause.cause instanceof Error && 'code' in cause.cause && cause.cause.code === 'data_recovery_required');
  assert.equal(database.close(), closing);
  await assert.rejects(database.lock(), unavailable);
  await assert.rejects(sql.get('select 1'), /closed|misuse/iu);
  assert.ok(typeof epoch === 'string');
  const reopenedLog = await SqliteLog.open(log, {epoch});
  await reopenedLog.close();
});

test('unknown SQL closure retains log exclusion and the exact original close failure', async t => {
  const {database, sql, log} = await fixture(t);
  const epoch = (await database.withGuard(guard => guard.raw.get('select epoch from data_runtime_state')))?.epoch;
  assert.ok(typeof epoch === 'string');
  const original = new Error('synthetic SQL close result unknown');
  const close = t.mock.method(sql, 'close', async () => {throw original;});
  try {
    const closing = database.close();
    await assert.rejects(closing, cause => cause instanceof DataError && cause.kind === 'Sql' && cause.cause === original);
    assert.equal(database.close(), closing);
    assert.equal(close.mock.callCount(), 1);
    await assert.rejects(database.lock(), unavailable);
    await assert.rejects(SqliteLog.open(log, {epoch}), cause => cause instanceof Error && 'code' in cause && cause.code === 'data_log_open_failed');
  } finally {close.mock.restore();}
});

test('drain and SQL close failures preserve both causes without releasing unknown ownership', async t => {
  const {database, sql} = await fixture(t);
  const guard = await database.lock(); guard.requireRecovery(); await guard.close();
  const original = new Error('synthetic SQL close failure');
  const close = t.mock.method(sql, 'close', async () => {throw original;});
  try {
    await assert.rejects(database.close(), cause => {
      assert.ok(cause instanceof DataError);
      assert.match(cause.message, /DATA_RUNTIME_CLOSE_FAILED/u);
      assert.ok(cause.cause instanceof AggregateError);
      const errors: unknown[] = cause.cause.errors;
      assert.equal(errors.length, 2);
      assert.ok(errors[0] instanceof DataError && errors[0].kind === 'Admission');
      assert.ok(errors[1] instanceof DataError && errors[1].kind === 'Sql' && errors[1].cause === original);
      return true;
    });
  } finally {close.mock.restore();}
});

test('log close failure retains the original cause and prevents another log owner', async t => {
  const {database, sql, log} = await fixture(t);
  const epoch = (await database.withGuard(guard => guard.raw.get('select epoch from data_runtime_state')))?.epoch;
  assert.ok(typeof epoch === 'string');
  assert.ok(database.owner !== undefined);
  const original = new Error('synthetic log close failure');
  const close = t.mock.method(database.owner, 'close', async () => {throw original;});
  try {
    const closing = database.close();
    await assert.rejects(closing, cause => cause instanceof DataError && cause.kind === 'Log' && cause.cause === original);
    assert.equal(database.close(), closing);
    assert.equal(close.mock.callCount(), 1);
    await assert.rejects(sql.get('select 1'), /closed|misuse/iu);
    await assert.rejects(SqliteLog.open(log, {epoch}), cause => cause instanceof Error && 'code' in cause && cause.code === 'data_log_open_failed');
  } finally {close.mock.restore();}
});

function quitFixture(database: Database, failAt?: string) {
  const order: string[] = [];
  const failure = new Error('synthetic task shutdown failure');
  const task = (name: string) => ({async shutdown(): Promise<void> {order.push(name); if (failAt === name) throw failure;}});
  const owners: QuitOwners = {
    sessions: task('sessions'), nativePreview: task('native'), literatureTrace: task('trace'),
    browserConnector: task('browser'), store: {sharedAgentConnection: () => database},
  };
  const platform: QuitPlatform = {
    emit() {}, mainWindow: () => null,
    exit(code) {assert.equal(code, 0); order.push('exit');},
    report(message) {throw new Error('Unexpected platform report: ' + message);},
  };
  return {owners, platform, order};
}

test('confirmed quit drains tasks and closes actual SQL before releasing the log and exiting', async t => {
  const {database, sql} = await fixture(t);
  const {owners, platform, order} = quitFixture(database);
  const owner = database.owner;
  assert.ok(owner !== undefined);
  const originalShutdown = owner.shutdown.bind(owner), originalClose = owner.close.bind(owner), sqlClose = sql.close.bind(sql);
  t.mock.method(owner, 'shutdown', async () => {const result = await originalShutdown(); order.push('drain'); return result;});
  t.mock.method(sql, 'close', async () => {await sqlClose(); order.push('sql');});
  t.mock.method(owner, 'close', async (drain = true) => {await originalClose(drain); order.push('log');});
  await confirmAppQuit(platform, owners);
  assert.deepEqual(order, ['sessions', 'native', 'trace', 'browser', 'drain', 'sql', 'log', 'exit']);
  await assert.rejects(database.lock(), unavailable);
  await assert.rejects(sql.get('select 1'), /closed|misuse/iu);
});

for (const failure of ['sessions', 'native', 'trace', 'browser']) {
  test(`failed ${failure} shutdown keeps the data owner open and prevents exit`, async t => {
    const {database} = await fixture(t);
    const {owners, platform, order} = quitFixture(database, failure);
    await assert.rejects(confirmAppQuit(platform, owners));
    assert.equal(order.includes('exit'), false);
    assert.equal(order.at(-1), failure);
    await database.withGuard(async guard => assert.equal((await guard.raw.get('select value from fixture_data'))?.value, '原始资料'));
  });
}

test('recovery-required data drain closes confirmed handles and permits safe process exit', async t => {
  const {database, sql, log} = await fixture(t);
  const guard = await database.lock();
  const epoch = (await guard.raw.get('select epoch from data_runtime_state'))?.epoch;
  assert.ok(typeof epoch === 'string');
  guard.requireRecovery(); await guard.close();
  const {owners, platform, order} = quitFixture(database);
  await confirmAppQuit(platform, owners);
  assert.equal(order.includes('exit'), true);
  await assert.rejects(sql.get('select 1'), /closed|misuse/iu);
  const reopened = await SqliteLog.open(log, {epoch});
  await reopened.close();
});

test('projection IO failure after confirmed pair close still permits safe process exit', async t => {
  const {database, sql, log} = await fixture(t);
  const owner = database.owner;
  assert.ok(owner !== undefined);
  const epoch = (await owner.inspect()).accepted.epoch;
  const shutdown = t.mock.method(owner, 'shutdown', async () => {
    throw new DataRuntimeError('data_projection_failed', {
      phase: 'state', epoch, position: 0n,
      cause: Object.assign(new Error('synthetic sqlite IO error'), {code: 'SQLITE_IOERR'}),
    });
  });
  const reports: string[] = [];
  const {owners, order} = quitFixture(database);
  const platform: QuitPlatform = {
    emit() {}, mainWindow: () => null,
    exit(code) {assert.equal(code, 0); order.push('exit');},
    report(message) {reports.push(message);},
  };
  try {
    await confirmAppQuit(platform, owners);
    assert.deepEqual(order, ['sessions', 'native', 'trace', 'browser', 'exit']);
    assert.deepEqual(reports, ['数据库关闭时遇到可恢复的 SQLite I/O 错误；应用将退出并在下次启动时检查和恢复。']);
    assert.equal(shutdown.mock.callCount(), 1);
    await assert.rejects(sql.get('select 1'), /closed|misuse/iu);
    const reopened = await SqliteLog.open(log, {epoch});
    await reopened.close();
  } finally {shutdown.mock.restore();}
});

test('projection IO failure during materialization remains a visible quit failure', async t => {
  const {database} = await fixture(t);
  const owner = database.owner;
  assert.ok(owner !== undefined);
  const epoch = (await owner.inspect()).accepted.epoch;
  const shutdown = t.mock.method(owner, 'shutdown', async () => {
    throw new DataRuntimeError('data_projection_failed', {
      phase: 'apply_batch', epoch, position: 0n,
      cause: Object.assign(new Error('synthetic sqlite IO error'), {code: 'SQLITE_IOERR'}),
    });
  });
  const {owners, platform, order} = quitFixture(database);
  try {
    await assert.rejects(confirmAppQuit(platform, owners), /DATA_RUNTIME_ADMISSION/u);
    assert.deepEqual(order, ['sessions', 'native', 'trace', 'browser']);
  } finally {shutdown.mock.restore();}
});

test('state projection IO failure from an owner shutdown still closes and exits', async t => {
  const {database, sql} = await fixture(t);
  const epoch = (await database.owner?.inspect())?.accepted.epoch;
  assert.ok(typeof epoch === 'string');
  const {owners, order} = quitFixture(database);
  const failure = new DataRuntimeError('data_projection_failed', {
    phase: 'state', epoch, position: 0n,
    cause: Object.assign(new Error('synthetic sqlite IO error'), {code: 'SQLITE_IOERR'}),
  });
  owners.sessions.shutdown = async () => {order.push('sessions'); throw new Error('agent shutdown failed', {cause: failure});};
  const reports: string[] = [];
  const platform: QuitPlatform = {
    emit() {}, mainWindow: () => null,
    exit(code) {assert.equal(code, 0); order.push('exit');},
    report(message) {reports.push(message);},
  };
  await confirmAppQuit(platform, owners);
  assert.deepEqual(order, ['sessions', 'native', 'trace', 'browser', 'exit']);
  assert.deepEqual(reports, ['退出期间遇到可恢复的 SQLite I/O 错误；应用将退出并在下次启动时检查和恢复。']);
  await assert.rejects(sql.get('select 1'), /closed|misuse/iu);
});
