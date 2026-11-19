import assert from 'node:assert/strict';
import {test, type TestContext} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import {DatabaseGuard} from '../../src/data-interface/database.mts';
import {PluginDataError} from '../../src/data-interface/plugin-resources.mts';
import {NalQueryResources} from '../../src/runtime-plugins/literature-nal-query/resources.mts';
import {save} from '../../src/runtime-plugins/literature-nal-query/save.mts';
import {QueryFailure, QueryFailureSerde, type QueryOutcome} from '../../src/runtime-plugins/literature-nal-query/error.mts';
import {SafeDatabaseError} from '../../src/runtime-plugins/native/safe-database-error.mts';
import {encodeJsonValue, decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {savePlanEncode, type SavePlan} from '@research-assistant/workbench-backend-sdk/nal-query';
import {fixture} from './duplicate-read-policies-fixture.mts';

const plan: SavePlan = savePlanEncode({definitions: [], cache: {some: {synthetic: 1n}}, legacyImported: true});
async function setup(t: TestContext) {
  const f = await fixture(t), queries = await NalQueryResources.load(f.catalog, {packageKey: f.key, manifest: {id: 'literature_library'}});
  await f.db.exec("CREATE TABLE nal_query_collections(id INTEGER PRIMARY KEY, revision INTEGER, definitions TEXT, cache TEXT, legacy_imported INTEGER); INSERT INTO nal_query_collections VALUES(1,0,'[]',NULL,0)");
  let recoveries = 0;
  const guard = new DatabaseGuard(f.db, undefined, () => {}, Promise.resolve());
  t.mock.method(guard, 'requireRecovery', () => {recoveries++;}); t.after(() => guard.close());
  return {...f, queries, guard, recoveries: () => recoveries};
}
async function rejected(action: () => Promise<unknown>): Promise<unknown> {
  try {await action();} catch (cause) {return cause;} return assert.fail('expected failure');
}
function failure(value: unknown): QueryFailure {assert.ok(value instanceof QueryFailure); return value;}
function sqlError(message: string) {return Object.assign(new Error(message), {code: 'SQLITE_AUTH', errno: 23});}

test('actual CAS commits decoded content and returns the revision observed after triggers', async t => {
  const f = await setup(t);
  await f.db.exec('CREATE TRIGGER extra_revision AFTER UPDATE ON nal_query_collections BEGIN UPDATE nal_query_collections SET revision=revision+4 WHERE id=1; END');
  const stored = await save(f.guard, f.queries, plan, 0n);
  assert.equal(stored.revision, 5n); assert.deepEqual(stored.content, {definitions: [], cache: {some: {synthetic: 1n}}, legacyImported: true});
  assert.equal((await f.queries.readRaw(f.db)).revision, 5n); assert.equal(f.db.inTransaction, false); assert.equal(f.recoveries(), 0);
});

test('CAS conflict precedes invalid JSON and only confirmed rollback exposes retry wording', async t => {
  const f = await setup(t); await f.db.exec("UPDATE nal_query_collections SET definitions='null'");
  const error = failure(await rejected(() => save(f.guard, f.queries, plan, -1n)));
  assert.equal(error.cause.kind, 'conflict'); assert.deepEqual(error.outcome, {status: 'rolledBack'});
  assert.equal(String(error), '查询集合已变化，请重试'); assert.equal(error.rollbackError, null);
  assert.equal((await f.queries.readRaw(f.db)).definitionsJson, 'null'); assert.equal(f.recoveries(), 0);
});

for (const [column, value] of [['definitions', 'null'], ['cache', '{']] as const)
  test(`known ${column} JSON failure rolls back actual content and revision`, async t => {
    const f = await setup(t), before = await f.queries.readRaw(f.db);
    await f.db.exec(`CREATE TRIGGER bad_json AFTER UPDATE ON nal_query_collections BEGIN UPDATE nal_query_collections SET ${column}='${value}' WHERE id=1; END`);
    const error = failure(await rejected(() => save(f.guard, f.queries, plan, 0n)));
    assert.equal(error.cause.kind, 'invalidStructure'); assert.equal(String(error), '关系数据结构无效');
    assert.deepEqual(error.outcome, {status: 'rolledBack'}); assert.deepEqual(await f.queries.readRaw(f.db), before);
    assert.equal(f.db.inTransaction, false); assert.equal(f.recoveries(), 0);
  });

test('nested BEGIN failure leaves the caller transaction and its uncommitted values intact', async t => {
  const f = await setup(t); await f.db.exec('BEGIN; UPDATE nal_query_collections SET revision=8');
  const error = failure(await rejected(() => save(f.guard, f.queries, plan, 8n)));
  assert.ok(error.cause.kind === 'database'); assert.equal(error.cause.diagnostic.phase, 'begin');
  assert.deepEqual(error.outcome, {status: 'notStarted'}); assert.equal(f.db.inTransaction, true);
  assert.equal((await f.queries.readRaw(f.db)).revision, 8n); assert.equal(f.recoveries(), 0);
  await f.db.exec('ROLLBACK'); assert.equal((await f.queries.readRaw(f.db)).revision, 0n);
});

test('Int64 revision overflow remains a typed read failure and rolls back', async t => {
  const f = await setup(t); await f.db.exec('UPDATE nal_query_collections SET revision=9223372036854775807');
  const error = failure(await rejected(() => save(f.guard, f.queries, plan, 9223372036854775807n)));
  assert.ok(error.cause.kind === 'data'); assert.ok(error.cause.diagnostic instanceof PluginDataError);
  assert.deepEqual(error.outcome, {status: 'rolledBack'}); assert.equal((await f.queries.readRaw(f.db)).revision, 9223372036854775807n);
  assert.equal(f.recoveries(), 0);
});

test('actual denied rollback after conflict is unknown with no observed revision or retry phrase', async t => {
  const f = await setup(t);
  f.db.authorizer({default: 'allow', deny: [{action: sqlite3.TRANSACTION, arg1: 'ROLLBACK'}]});
  const error = failure(await rejected(() => save(f.guard, f.queries, plan, -1n)));
  assert.equal(error.cause.kind, 'conflict'); assert.deepEqual(error.outcome, {status: 'unknown', observedRevision: null});
  assert.ok(error.rollbackError instanceof SafeDatabaseError); assert.equal(error.rollbackError.phase, 'rollback');
  assert.equal(f.db.inTransaction, true); assert.equal(f.recoveries(), 1); assert.equal(String(error).includes('查询集合已变化'), false);
  const output = encodeJsonValue(error.toJSON()); assert.equal(new TextDecoder().decode(output).includes('observedRevision'), false);
});

test('actual ignored rollback retains the decode observation and never claims a commit', async t => {
  const f = await setup(t);
  await f.db.exec("CREATE TRIGGER bad_json AFTER UPDATE ON nal_query_collections BEGIN UPDATE nal_query_collections SET definitions='null' WHERE id=1; END");
  f.db.authorizer({default: 'allow', ignore: [{action: sqlite3.TRANSACTION, arg1: 'ROLLBACK'}]});
  const error = failure(await rejected(() => save(f.guard, f.queries, plan, 0n)));
  assert.equal(error.cause.kind, 'invalidStructure'); assert.deepEqual(error.outcome, {status: 'unknown', observedRevision: 1n});
  assert.equal(error.rollbackError?.code, 'nal_query_transaction_unsettled');
  assert.equal(f.db.inTransaction, true); assert.equal(f.recoveries(), 1);
});

test('actual ignored commit keeps the live transaction and signals recovery', async t => {
  const f = await setup(t);
  f.db.authorizer({default: 'allow', ignore: [{action: sqlite3.TRANSACTION, arg1: 'COMMIT'}]});
  const error = failure(await rejected(() => save(f.guard, f.queries, plan, 0n)));
  assert.ok(error.cause.kind === 'database'); assert.equal(error.cause.diagnostic.code, 'nal_query_transaction_unsettled');
  assert.deepEqual(error.outcome, {status: 'unknown', observedRevision: 1n}); assert.equal(error.rollbackError, null);
  assert.equal(f.db.inTransaction, true); assert.equal((await f.queries.readRaw(f.db)).revision, 1n); assert.equal(f.recoveries(), 1);
});

test('actual denied commit followed by confirmed rollback leaves owner usable', async t => {
  const f = await setup(t);
  f.db.authorizer({default: 'allow', deny: [{action: sqlite3.TRANSACTION, arg1: 'COMMIT'}]});
  const error = failure(await rejected(() => save(f.guard, f.queries, plan, 0n)));
  assert.ok(error.cause.kind === 'database'); assert.equal(error.cause.diagnostic.phase, 'commit');
  assert.deepEqual(error.outcome, {status: 'rolledBack'}); assert.equal(error.rollbackError, null);
  assert.equal(f.db.inTransaction, false); assert.equal((await f.queries.readRaw(f.db)).revision, 0n); assert.equal(f.recoveries(), 0);
});

for (const settled of ['COMMIT', 'ROLLBACK'] as const)
  test(`physical ${settled} followed by an exec failure is unknown despite autocommit`, async t => {
    const f = await setup(t), exec = f.db.exec.bind(f.db), sentinel = sqlError('synthetic completion fault');
    t.mock.method(f.db, 'exec', async (sql: string) => {
      if (sql === 'COMMIT') {await exec(settled); throw sentinel;}
      return exec(sql);
    });
    const error = failure(await rejected(() => save(f.guard, f.queries, plan, 0n)));
    assert.ok(error.cause.kind === 'database'); assert.equal(error.cause.diagnostic.phase, 'commit');
    assert.ok(error.cause.diagnostic.originalSqlFailure); assert.deepEqual(error.outcome, {status: 'unknown', observedRevision: 1n});
    assert.equal(error.rollbackError, null); assert.equal(f.db.inTransaction, false); assert.equal(f.recoveries(), 1);
    assert.equal((await f.queries.readRaw(f.db)).revision, settled === 'COMMIT' ? 1n : 0n);
  });

test('BEGIN physically opened before exec failure is unknown and remains open for recovery', async t => {
  const f = await setup(t), exec = f.db.exec.bind(f.db);
  t.mock.method(f.db, 'exec', async (sql: string) => {await exec(sql); if (sql === 'BEGIN DEFERRED') throw sqlError('synthetic begin completion fault');});
  const error = failure(await rejected(() => save(f.guard, f.queries, plan, 0n)));
  assert.ok(error.cause.kind === 'database'); assert.equal(error.cause.diagnostic.phase, 'begin');
  assert.deepEqual(error.outcome, {status: 'unknown', observedRevision: null}); assert.equal(f.db.inTransaction, true);
  assert.equal((await f.queries.readRaw(f.db)).revision, 0n); assert.equal(f.recoveries(), 1);
});

for (const sentinel of [undefined, Symbol('logical unwind'), new Error('logical unwind')])
  for (const mode of ['updateIn', 'readRaw'] as const) test(`${mode} ${String(sentinel)} unwinds without rollback and signals recovery`, async t => {
    const f = await setup(t); t.mock.method(f.queries, mode, async () => {throw sentinel;});
    assert.equal(await rejected(() => save(f.guard, f.queries, plan, 0n)), sentinel);
    assert.equal(f.db.inTransaction, true); assert.equal(f.recoveries(), 1);
    const row = await f.db.get('SELECT revision FROM nal_query_collections'); assert.equal(row?.revision, mode === 'updateIn' ? 0n : 1n);
  });

test('unknown JSON access failure remains the same unwind after the actual SQL write', async t => {
  const f = await setup(t), raw = f.queries.readRaw.bind(f.queries), sentinel = Symbol('decode access unwind');
  t.mock.method(f.queries, 'readRaw', async (db: Parameters<NalQueryResources['readRaw']>[0]) => {
    const row = await raw(db); Object.defineProperty(row, 'cacheJson', {get() {throw sentinel;}}); return row;
  });
  assert.equal(await rejected(() => save(f.guard, f.queries, plan, 0n)), sentinel);
  assert.equal(f.db.inTransaction, true); assert.equal(f.recoveries(), 1);
  assert.equal((await f.db.get('SELECT revision FROM nal_query_collections'))?.revision, 1n);
});

test('wire-like unknown data objects are not promoted to trusted storage errors', async t => {
  const f = await setup(t), sentinel = {kind: 'data', diagnostic: {code: 'pretend-data'}};
  t.mock.method(f.queries, 'readRaw', async () => {throw sentinel;});
  assert.equal(await rejected(() => save(f.guard, f.queries, plan, 0n)), sentinel);
  assert.equal(f.db.inTransaction, true); assert.equal(f.recoveries(), 1);
});

test('typed resource failure keeps the owned error instance and performs original rollback', async t => {
  const f = await setup(t), diagnostic = new PluginDataError('fixture_known', 'safe known error', f.key, 'fixture', 1, 'read');
  t.mock.method(f.queries, 'readRaw', async () => {throw {kind: 'data', diagnostic};});
  const error = failure(await rejected(() => save(f.guard, f.queries, plan, 0n)));
  assert.ok(error.cause.kind === 'data'); assert.equal(error.cause.diagnostic, diagnostic);
  assert.deepEqual(error.outcome, {status: 'rolledBack'}); assert.equal(f.recoveries(), 0);
});

test('actual SQL prepare failure survives save rollback and public Data diagnostic encoding', async t => {
  const f = await setup(t); await f.db.exec('DROP TABLE nal_query_collections');
  const error = failure(await rejected(() => save(f.guard, f.queries, plan, 0n)));
  assert.ok(error.cause.kind === 'data'); const diagnostic = error.cause.diagnostic;
  assert.ok(diagnostic instanceof PluginDataError); assert.ok(diagnostic.originalSqlFailure);
  assert.equal(diagnostic.phase, 'prepare'); assert.equal(diagnostic.sqliteCode, 'SQLITE_ERROR');
  assert.equal(diagnostic.resourceId, 'literature.nal-query-collections.save');
  assert.deepEqual(error.outcome, {status: 'rolledBack'}); assert.equal(f.recoveries(), 0);
  const encoded = encodeJsonValue(error.toJSON()), text = new TextDecoder().decode(encoded);
  assert.equal(text.includes('originalSqlFailure'), false); assert.equal(text.includes('"resourceVersion":1,'), true);
  assert.deepEqual(QueryFailureSerde.encode(QueryFailureSerde.decode(encoded)), encoded);
});

for (const outcome of [{status: 'notStarted'}, {status: 'committed', revision: 9n}, {status: 'unknown', observedRevision: null}] satisfies QueryOutcome[])
  test(`conflict ${outcome.status} retains original wording and finite wire shape`, () => {
    const error = new QueryFailure({kind: 'conflict'}, outcome), encoded = encodeJsonValue(error.toJSON());
    assert.equal(String(error).includes('查询集合已变化'), false);
    assert.deepEqual(QueryFailureSerde.encode(QueryFailureSerde.decode(encoded)), encoded);
    const text = new TextDecoder().decode(encoded); assert.equal(text.includes('rollbackError'), false);
    assert.equal(text.includes('observedRevision'), false);
  });

test('finite wire serialization retains safe database diagnostics and hides owned SQL payload', async t => {
  const f = await setup(t);
  const original = await rejected(() => f.db.exec('SELECT ??? synthetic_private_sql'));
  const diagnostic = SafeDatabaseError.sql('read', original), error = new QueryFailure({kind: 'database', diagnostic},
    {status: 'unknown', observedRevision: 9007199254740993n}, diagnostic);
  assert.equal(error.cause.kind, 'database'); assert.equal(error.rollbackError, diagnostic);
  const encoded = encodeJsonValue(error.toJSON()), text = new TextDecoder().decode(encoded);
  assert.equal(text.includes('synthetic_private_sql'), false); assert.equal(text.includes('originalSqlFailure'), false);
  assert.equal(text.includes('"observedRevision":9007199254740993'), true);
  assert.deepEqual(QueryFailureSerde.encode(QueryFailureSerde.decode(encoded)), encoded);
  const value = decodeJsonValue(encoded); assert.ok(value !== null && typeof value === 'object');
  assert.ok(diagnostic.originalSqlFailure);
});
