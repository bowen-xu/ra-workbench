import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {test, type TestContext} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import {DataRuntimeError} from '@research-assistant/data-runtime';
import {RaftLog} from '@research-assistant/data-runtime/raft';
import {AppStore} from '../../src/storage/app-store.mts';
import {AppStorePorts, type AppStoreSources} from '../../src/storage/ports.mts';
import type {Connection} from '../../src/storage/connection.mts';
import {StorageError} from '../../src/storage/error.mts';
import {BASELINE_VERSION, MIGRATIONS, PRE_RESET_080_VERSION} from '../../src/storage/migrations.mts';
import {Database} from '../../src/data-interface/database.mts';
import {sources} from '../../src/app/core-sources.mts';
import {RuntimeEvents} from '../../src/runtime-events.mts';
import {openNoteProjectionRuntime} from '../../src/notes/catalog/node-runtime.mts';
import {registerProjectionFunctions} from '../../src/notes/projection-functions.mts';
import {register as registerIdentity} from '../../src/data-interface/operation-identity.mts';
import {register as registerValues} from '../../src/data-interface/value-functions.mts';
import {registerFunctions} from '../../src/storage/schema-compat.mts';

interface Attempt {readonly connection: Connection; log: RaftLog | undefined}
async function fixture(t: TestContext) {
  const directory = await mkdtemp(fileURLToPath(new URL('../../../../.tmp/startup-cleanup-', import.meta.url)));
  const runtime = await openNoteProjectionRuntime();
  const dataDirectory = path.join(directory, 'data');
  const filename = path.join(dataDirectory, 'research-assistant.sqlite3'), logPath = path.join(dataDirectory, 'data-log');
  const paths = {dataDirectory, agentConfigurationDirectory: path.join(directory, 'configuration')};
  const attempts: Attempt[] = [], stores: AppStore[] = [];
  const lock = Database.lockExistingPair.bind(Database);
  t.mock.method(Database, 'lockExistingPair', async (connection: Connection, filename: string) => {
    const attempt: Attempt = {connection, log: undefined}; attempts.push(attempt);
    attempt.log = await lock(connection, filename); return attempt.log;
  });
  t.after(async () => {
    t.mock.reset();
    try {
      for (const store of stores) await store.sharedAgentConnection().close();
      for (const attempt of attempts) {
        if (attempt.connection.open) await attempt.connection.close();
        await attempt.log?.close();
      }
    } finally {runtime.close(); await rm(directory, {recursive: true, force: true});}
  });
  async function open(overrides: Partial<AppStoreSources> = {}): Promise<AppStore> {
    const ports = AppStorePorts.withEvents(new RuntimeEvents(() => {}), {...sources(), ...overrides, noteProjectionRuntime: runtime});
    const store = await AppStore.openWithPaths(paths, ports); stores.push(store); return store;
  }
  async function inspect<Value>(read: (sql: Connection) => Promise<Value>): Promise<Value> {
    const sql = await sqlite3.open(filename);
    try {
      registerProjectionFunctions(sql, runtime); registerFunctions(sql); registerIdentity(sql); await registerValues(sql);
      return await read(sql);
    } finally {await sql.close();}
  }
  const seed = await open();
  await seed.query(sql => sql.exec("create table startup_fixture(value text); insert into startup_fixture values('before');"));
  const observedEpoch = await seed.query(async sql => (await sql.get('select epoch from data_runtime_state'))?.epoch);
  assert.ok(typeof observedEpoch === 'string');
  const epoch = observedEpoch;
  await seed.sharedAgentConnection().close();
  async function assertReleased(): Promise<void> {
    const attempt = attempts.at(-1); assert.ok(attempt !== undefined);
    assert.equal(attempt.connection.open, false);
    assert.equal(runtime.text.fold('A'), 'a', 'startup failure must not close the borrowed query owner');
    const log = await RaftLog.open(logPath, {epoch}); await log.close();
  }
  return {open, inspect, attempts, epoch, logPath, assertReleased};
}

test('checksum rejection closes startup SQL/log resources and allows repaired retry', async t => {
  const f = await fixture(t), migration = MIGRATIONS.at(-1); assert.ok(migration !== undefined);
  await f.inspect(sql => sql.run('update migration_checksums set sha256=?1 where version=?2', '0'.repeat(64), migration.version));
  await assert.rejects(f.open(), cause => cause instanceof StorageError && cause.code === 'DATA_RUNTIME_MIGRATION_CHECKSUM_MISMATCH');
  await f.assertReleased();
  assert.equal((await f.inspect(sql => sql.get('select sha256 from migration_checksums where version=?1', migration.version)))?.sha256, '0'.repeat(64));
  await f.inspect(sql => sql.run('update migration_checksums set sha256=?1 where version=?2', migration.sha256, migration.version));
  const reopened = await f.open();
  await reopened.query(async sql => {
    assert.equal((await sql.get('select value from startup_fixture'))?.value, 'before');
    assert.equal((await sql.get('select epoch from data_runtime_state'))?.epoch, f.epoch);
  });
});

test('recovery callback failure rolls back its open transaction and preserves the exact original error', async t => {
  const f = await fixture(t), original = new Error('synthetic startup recovery failure');
  let calls = 0;
  await assert.rejects(f.open({startupRecoveryHook: async sql => {
    calls += 1;
    await sql.exec("begin immediate; update startup_fixture set value='uncommitted';");
    throw original;
  }}), cause => cause === original);
  assert.equal(calls, 1);
  await f.assertReleased();
  assert.equal((await f.inspect(sql => sql.get('select value from startup_fixture')))?.value, 'before');
  assert.equal((await f.inspect(sql => sql.get('pragma integrity_check')))?.integrity_check, 'ok');
  const reopened = await f.open();
  assert.equal(await reopened.query(async sql => (await sql.get('select epoch from data_runtime_state'))?.epoch), f.epoch);
});

test('unknown SQL cleanup keeps log exclusion and both startup and cleanup errors', async t => {
  const f = await fixture(t), original = new Error('synthetic recovery failure'), cleanup = new Error('synthetic SQL cleanup failure');
  await assert.rejects(f.open({startupRecoveryHook: async sql => {
    t.mock.method(sql, 'close', async () => {throw cleanup;});
    throw original;
  }}), cause => {
    assert.ok(cause instanceof StorageError && cause.code === 'DATA_RUNTIME_STARTUP_CLEANUP_FAILED');
    assert.ok(cause.cause instanceof AggregateError);
    assert.deepEqual(cause.cause.errors, [original, cleanup]);
    assert.match(cause.message, /synthetic recovery failure/u);
    assert.match(cause.message, /synthetic SQL cleanup failure/u);
    return true;
  });
  const attempt = f.attempts.at(-1); assert.ok(attempt !== undefined);
  assert.equal(attempt.connection.open, true);
  await assert.rejects(RaftLog.open(f.logPath, {epoch: f.epoch}), cause => cause instanceof DataRuntimeError && cause.code === 'data_log_open_failed');
});

test('log cleanup failure keeps the original startup cause after SQL is confirmed closed', async t => {
  const f = await fixture(t), original = new Error('synthetic recovery failure'), cleanup = new Error('synthetic log cleanup failure');
  await assert.rejects(f.open({startupRecoveryHook: async () => {
    const log = f.attempts.at(-1)?.log; assert.ok(log !== undefined);
    t.mock.method(log, 'close', async () => {throw cleanup;});
    throw original;
  }}), cause => {
    assert.ok(cause instanceof StorageError && cause.code === 'DATA_RUNTIME_STARTUP_CLEANUP_FAILED');
    assert.ok(cause.cause instanceof AggregateError);
    assert.deepEqual(cause.cause.errors, [original, cleanup]);
    return true;
  });
  assert.equal(f.attempts.at(-1)?.connection.open, false);
  await assert.rejects(RaftLog.open(f.logPath, {epoch: f.epoch}), cause => cause instanceof DataRuntimeError && cause.code === 'data_log_open_failed');
});

test('paired pre-reset 0.8.0 database (v1..v251) upgrades cleanly to baseline v0 and survives cold reopen', async t => {
  const f = await fixture(t), baseline = MIGRATIONS[0]; assert.ok(baseline !== undefined);
  await f.inspect(async sql => {
    await sql.run('delete from migration_checksums');
    await sql.run('delete from schema_migrations');
    for (const version of [1, 207, 250, PRE_RESET_080_VERSION]) {
      await sql.run("insert into schema_migrations (version, applied_at) values (?1, '2026-12-11T14:40:01.840Z')", version);
      await sql.run("insert into migration_checksums (version, sha256, recorded_at) values (?1, ?2, '2026-12-11T14:40:01.840Z')", version, 'a'.repeat(64));
    }
  });
  const upgraded = await f.open();
  await upgraded.query(async sql => {
    const versions = (await sql.all('select version from schema_migrations order by version')).map(row => Number(row.version));
    assert.deepEqual(versions, MIGRATIONS.map(migration => migration.version));
    assert.equal((await sql.get('select sha256 from migration_checksums where version=?1', BASELINE_VERSION))?.sha256, baseline.sha256);
    assert.equal((await sql.get('select value from startup_fixture'))?.value, 'before');
    assert.equal((await sql.get('select epoch from data_runtime_state'))?.epoch, f.epoch);
  });
  await upgraded.sharedAgentConnection().close();
  const coldReopened = await f.open();
  await coldReopened.query(async sql => {
    assert.equal((await sql.get('select value from startup_fixture'))?.value, 'before');
    assert.equal((await sql.get('select epoch from data_runtime_state'))?.epoch, f.epoch);
  });
});

test('incompatible pre-0.8.0 paired database (v1..v200) is still rejected cleanly', async t => {
  const f = await fixture(t);
  await f.inspect(async sql => {
    await sql.run('delete from migration_checksums');
    await sql.run('delete from schema_migrations');
    for (const version of [1, 200]) {
      await sql.run("insert into schema_migrations (version, applied_at) values (?1, '2026-12-11T14:40:01.840Z')", version);
      await sql.run("insert into migration_checksums (version, sha256, recorded_at) values (?1, ?2, '2026-12-11T14:40:01.840Z')", version, 'b'.repeat(64));
    }
  });
  await assert.rejects(f.open(), cause => cause instanceof StorageError && cause.code === 'DATA_RUNTIME_MIGRATION_UNKNOWN_VERSION');
  await f.assertReleased();
});
