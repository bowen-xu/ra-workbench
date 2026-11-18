import assert from 'node:assert/strict';
import {test, type TestContext} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import {DocumentCheckpointSerde, type CheckpointWrite, type CheckpointRecord} from '@research-assistant/workbench-backend-sdk/writing-checkpoint';
import type {DataRows} from '@research-assistant/workbench-backend-sdk/data';
import {SaveOutcomeSerde, type SaveOutcome} from '../../src/runtime-plugins/literature-catalog/save/error.wire.mts';
import {NativeHostErrorSerde} from '../../src/runtime-plugins/native/diagnostics.mts';
import {SafeDatabaseError} from '../../src/runtime-plugins/native/safe-database-error.mts';
import {PluginDataError} from '../../src/data-interface/plugin-resources.mts';
import {Origin, type OutcomeState} from '../../src/runtime-plugins/writing-projects/files/checkpoints.mts';
import {checkpointSaveIn} from '../../src/runtime-plugins/writing-projects/files/checkpoints/save.mts';
import type {Connection} from '../../src/storage/connection.mts';

type Mode = 'normal' | 'writeFailure' | 'commitFailure';
type StepState = Parameters<typeof checkpointSaveIn>[4];
const manuscriptId = 'synthetic-manuscript';
const write: CheckpointWrite = {expectedRevision: null, checkpoint: {schemaVersion: 1, manuscriptId, relativePath: 'main.tex',
  version: 2n, content: '保留正文 🧪', reviewBaseline: '基线', savedSha256: 'a'.repeat(64), savedVersion: 1n,
  operations: [], saveIntent: null, editorReceipt: null}};
const record: CheckpointRecord = {revision: 1n, checkpoint: write.checkpoint};

async function fixture(t: TestContext, mode: Mode = 'normal') {
  const db = await sqlite3.open(':memory:'); db.configure('integerMode', 'bigint');
  t.after(async () => {db.authorizer(null); if (db.inTransaction) await db.exec('ROLLBACK'); await db.close();});
  await db.exec('pragma foreign_keys=on; create table projects(id text primary key); create table checkpoints(manuscript_id text, path text, revision integer, checkpoint_json text, primary key(manuscript_id,path)); create table parent(id integer primary key); create table child(parent_id integer references parent(id) deferrable initially deferred)');
  await db.run('insert into projects values(?1)', [manuscriptId]);
  const resources: Parameters<typeof checkpointSaveIn>[2] = {
    async read(connection, id, path) {
      const row = await connection.get('select revision,checkpoint_json from checkpoints where manuscript_id=?1 and path=?2', [id, path]);
      if (!row) return {rows: []};
      assert.equal(typeof row.revision, 'bigint'); assert.equal(typeof row.checkpoint_json, 'string');
      if (typeof row.revision !== 'bigint' || typeof row.checkpoint_json !== 'string') throw new Error('invalid fixture row');
      return {rows: [[{kind: 'integer', value: row.revision}, {kind: 'text', value: row.checkpoint_json}]]};
    },
    async write(connection, value, json) {
      try {
        await connection.run('insert into checkpoints values(?1,?2,?3,?4)', [value.checkpoint.manuscriptId, value.checkpoint.relativePath, value.revision, json]);
        if (mode === 'writeFailure') await connection.exec('insert into missing_fixture_table values(1)');
        if (mode === 'commitFailure') await connection.run('insert into child values(?1)', [1n]);
      } catch (cause) {
        const safe = SafeDatabaseError.sql('checkpoint_write', cause);
        const error = new PluginDataError('plugin_data_sql_failed', 'synthetic checkpoint write failed', 'synthetic-package', 'fixture.checkpoint', 1, 'write');
        error.safeCause = safe.safeCause; error.sqliteCode = safe.sqliteCode ?? undefined;
        error.sqliteExtendedCode = safe.sqliteExtendedCode ?? undefined; error.originalSqlFailure = safe.originalSqlFailure ?? undefined;
        throw error;
      }
    },
  };
  const operation: Parameters<typeof checkpointSaveIn>[0] = {key: 'synthetic-package', manuscriptId,
    resources: {projects: {async get(connection, id): Promise<DataRows> {
      const row = await connection.get('select id from projects where id=?1', [id]);
      if (!row) return {rows: []};
      if (typeof row.id !== 'string') throw new Error('invalid project fixture row');
      return {rows: [[{kind: 'text', value: row.id}]]};
    }}}};
  async function state(writeRequired = true, current: CheckpointRecord | null = null): Promise<StepState> {
    const origin = new Origin('synthetic-instance', 'synthetic-request');
    return {origin, project: {rows: await operation.resources.projects.get(db, manuscriptId), result: {ok: true, value: {origin, value: undefined}}},
      record: {rows: await resources.read(db, manuscriptId, 'main.tex'), result: {ok: true, value: {origin, value: current}}},
      plan: {ok: true, value: {origin, value: {write, record, writeRequired}}}};
  }
  return {db, resources, operation, state};
}

function checkOutcome(outcome: SaveOutcome, expected: SaveOutcome): void {
  assert.deepEqual(outcome, expected);
  assert.deepEqual(SaveOutcomeSerde.decode(SaveOutcomeSerde.encode(outcome)), expected);
}

function checkFailure(result: Awaited<ReturnType<typeof checkpointSaveIn>>, outcome: SaveOutcome): void {
  assert.equal(result.value.ok, false);
  if (result.value.ok) throw new Error('expected original failure');
  result.value.error.saveOutcome = outcome;
  const wire = Buffer.from(NativeHostErrorSerde.encode(result.value.error)).toString();
  assert.match(wire, /"saveOutcome":\{"status":/u);
  assert.equal(wire.includes('missing_fixture_table'), false);
  assert.equal(wire.includes('保留正文'), false);
}

test('checkpoint write commits actual SQLite data and emits the shared committed status', async t => {
  const f = await fixture(t), outcome: OutcomeState = {value: {status: 'notStarted'}};
  const result = await checkpointSaveIn(f.operation, f.db, f.resources, write, await f.state(), outcome);
  assert.deepEqual(result, {value: {ok: true, value: {kind: 'Complete', record}}, unknown: false});
  checkOutcome(outcome.value, {status: 'committed', itemId: manuscriptId});
  assert.equal(f.db.inTransaction, false);
  const rows = await f.resources.read(f.db, manuscriptId, 'main.tex'), json = rows.rows[0]?.[1];
  assert.equal(json?.kind, 'text'); if (json?.kind !== 'text') throw new Error('checkpoint row missing');
  assert.deepEqual(DocumentCheckpointSerde.decode(Buffer.from(json.value)), write.checkpoint);
});

test('checkpoint replay and changed read snapshots preserve the previous outcome without another write', async t => {
  const f = await fixture(t), outcome: OutcomeState = {value: {status: 'notStarted'}};
  await checkpointSaveIn(f.operation, f.db, f.resources, write, await f.state(), outcome);
  const before = outcome.value;
  const replay = await checkpointSaveIn(f.operation, f.db, f.resources, write, await f.state(false, record), outcome);
  assert.equal(replay.value.ok, true); assert.equal(replay.unknown, false); assert.equal(outcome.value, before);
  assert.deepEqual(await f.db.get('select count(*) as count from checkpoints'), {count: 1n});
  const stale = await f.state(); stale.project = null;
  const changed = await checkpointSaveIn(f.operation, f.db, f.resources, write, stale, outcome);
  assert.equal(changed.value.ok && changed.value.value.kind, 'Project'); assert.equal(changed.unknown, false);
  assert.equal(outcome.value, before); assert.equal(f.db.inTransaction, false);
});

test('a failed first write is rolled back and serialized as the original known rollback outcome', async t => {
  const f = await fixture(t, 'writeFailure'), outcome: OutcomeState = {value: {status: 'notStarted'}};
  const result = await checkpointSaveIn(f.operation, f.db, f.resources, write, await f.state(), outcome);
  assert.equal(result.unknown, false); assert.equal(f.db.inTransaction, false);
  checkOutcome(outcome.value, {status: 'rolledBack'}); checkFailure(result, outcome.value);
  assert.deepEqual(await f.db.all('select * from checkpoints'), []);
});

test('rolling back a later write cannot erase an earlier committed or unknown effect', async t => {
  for (const before of [{status: 'committed', itemId: 'earlier-effect'}, {status: 'unknown'}] as const) {
    const f = await fixture(t, 'writeFailure'), outcome: OutcomeState = {value: before};
    const result = await checkpointSaveIn(f.operation, f.db, f.resources, write, await f.state(), outcome);
    assert.equal(result.unknown, false); assert.equal(f.db.inTransaction, false);
    checkOutcome(outcome.value, {status: 'unknown'}); checkFailure(result, outcome.value);
    assert.deepEqual(await f.db.all('select * from checkpoints'), []);
  }
});

test('deferred foreign-key commit failure rolls back the actual checkpoint and retains the commit diagnostic', async t => {
  const f = await fixture(t, 'commitFailure'), outcome: OutcomeState = {value: {status: 'notStarted'}};
  const result = await checkpointSaveIn(f.operation, f.db, f.resources, write, await f.state(), outcome);
  assert.equal(result.unknown, false); assert.equal(f.db.inTransaction, false);
  checkOutcome(outcome.value, {status: 'rolledBack'}); checkFailure(result, outcome.value);
  if (result.value.ok) throw new Error('expected commit failure');
  assert.equal(result.value.error.saveDatabaseError?.phase, 'checkpoint_commit');
  assert.equal(result.value.error.saveDatabaseError?.sqliteCode, 'ConstraintViolation');
  assert.deepEqual(await f.db.all('select * from checkpoints'), []);
  assert.deepEqual(await f.db.all('select * from child'), []);
});

test('SQLite rollback denial keeps the real transaction and reports unknown with rollback diagnostics', async t => {
  const f = await fixture(t, 'writeFailure'), outcome: OutcomeState = {value: {status: 'notStarted'}};
  f.db.authorizer({default: 'allow', deny: [{action: sqlite3.TRANSACTION, arg1: 'ROLLBACK'}]});
  const result = await checkpointSaveIn(f.operation, f.db, f.resources, write, await f.state(), outcome);
  assert.equal(result.unknown, true); assert.equal(f.db.inTransaction, true);
  checkOutcome(outcome.value, {status: 'unknown'}); checkFailure(result, outcome.value);
  if (result.value.ok) throw new Error('expected rollback failure');
  assert.equal(result.value.error.saveRollbackError?.phase, 'checkpoint_rollback');
  assert.equal(result.value.error.saveRollbackError?.sqliteCode, 'AuthorizationForStatementDenied');
  assert.deepEqual(await f.db.get('select count(*) as count from checkpoints'), {count: 1n});
});

test('lost acknowledgement after a real commit retains committed bytes and an unknown operation outcome', async t => {
  const f = await fixture(t), outcome: OutcomeState = {value: {status: 'notStarted'}};
  const connection = new Proxy(f.db, {get(target, key) {
    if (key === 'exec') return async (sql: string): Promise<void> => {await target.exec(sql); if (sql === 'COMMIT') throw new Error('synthetic lost commit acknowledgement');};
    const value: unknown = Reflect.get(target, key, target);
    return typeof value === 'function' ? value.bind(target) : value;
  }});
  const result = await checkpointSaveIn(f.operation, connection, f.resources, write, await f.state(), outcome);
  assert.equal(result.unknown, true); assert.equal(f.db.inTransaction, false);
  checkOutcome(outcome.value, {status: 'unknown'}); checkFailure(result, outcome.value);
  assert.deepEqual(await f.db.get('select count(*) as count from checkpoints'), {count: 1n});
});

test('failed nested begin preserves the existing transaction for its original owner', async t => {
  const f = await fixture(t), outcome: OutcomeState = {value: {status: 'notStarted'}}, state = await f.state();
  await f.db.exec('BEGIN'); await f.db.run('insert into parent values(?1)', [5n]);
  const result = await checkpointSaveIn(f.operation, f.db, f.resources, write, state, outcome);
  assert.equal(result.unknown, true); assert.equal(f.db.inTransaction, true);
  checkOutcome(outcome.value, {status: 'notStarted'}); checkFailure(result, outcome.value);
  await f.db.exec('COMMIT'); assert.deepEqual(await f.db.all('select id from parent'), [{id: 5n}]);
});
