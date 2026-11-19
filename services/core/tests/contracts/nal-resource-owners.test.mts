import assert from 'node:assert/strict';
import {test, type TestContext} from 'node:test';
import {AcceptedDataResource} from '../../src/runtime-plugins/data.mts';
import {BootstrapResources} from '../../src/runtime-plugins/literature-nal-bootstrap/resources.mts';
import {NalQueryResources} from '../../src/runtime-plugins/literature-nal-query/resources.mts';
import {PluginDataError} from '../../src/data-interface/plugin-resources.mts';
import type {SavePlan} from '@research-assistant/workbench-backend-sdk/nal-query';
import {fixture} from './duplicate-read-policies-fixture.mts';

const plan: SavePlan = {definitionsJson: '[{"raw":"保存😀"}]', cacheJson: null, legacyImported: true};
async function setup(t: TestContext) {
  const f = await fixture(t);
  const queries = await NalQueryResources.load(f.catalog, {packageKey: f.key, manifest: {id: 'literature_library'}});
  await f.db.exec('CREATE TABLE nal_query_collections(id INTEGER PRIMARY KEY, revision INTEGER, definitions TEXT, cache TEXT, legacy_imported INTEGER)');
  return {...f, queries};
}
function handles(queries: NalQueryResources) {
  const read: unknown = Reflect.get(queries, 'read'), write: unknown = Reflect.get(queries, 'write');
  assert.ok(read instanceof AcceptedDataResource); assert.ok(write instanceof AcceptedDataResource);
  return {read, write};
}
function withRead(queries: NalQueryResources, read: AcceptedDataResource): NalQueryResources {
  const value: unknown = Reflect.construct(NalQueryResources, [read, handles(queries).write]);
  assert.ok(value instanceof NalQueryResources); return value;
}
function dataCause(value: unknown): PluginDataError {
  assert.ok(typeof value === 'object' && value !== null && 'kind' in value && value.kind === 'data');
  assert.ok('diagnostic' in value && value.diagnostic instanceof PluginDataError);
  return value.diagnostic;
}
function assertData(value: unknown, phase: string, safeCause: string): boolean {
  const error = dataCause(value); assert.equal(error.phase, phase); assert.equal(error.safeCause, safeCause); return true;
}

test('original BootstrapResources clone owns all 45 accepted handles and grants without reloading the package', async t => {
  const f = await fixture(t), original = f.merge.bootstrap, loaded = f.resources.length;
  const copy = original.clone();
  assert.ok(copy instanceof BootstrapResources); assert.notEqual(copy, original); assert.equal(f.resources.length, loaded);
  const names = Object.keys(original); assert.equal(names.length, 45); assert.deepEqual(Object.keys(copy), names);
  for (const name of names) {
    const left: unknown = Reflect.get(original, name), right: unknown = Reflect.get(copy, name);
    assert.ok(left instanceof AcceptedDataResource); assert.ok(right instanceof AcceptedDataResource);
    assert.notEqual(left, right); assert.notEqual(left.grant(), right.grant());
    assert.notEqual(left.grant().columns, right.grant().columns);
    assert.deepEqual(left.grant(), right.grant()); assert.equal(left.sql(), right.sql());
    assert.equal(left.packageKey(), right.packageKey()); assert.equal(left.ownerId(), right.ownerId());
  }
  assert.equal(copy.stateResources().revision, copy.state_revision);
  assert.equal(copy.stateResources().concepts, copy.state_concepts);
  assert.equal(copy.stateResources().statements, copy.state_statements);
  assert.equal(copy.stateResources().annotations, copy.state_annotations);
  assert.equal(copy.stateResources().rules, copy.state_rules);
  assert.equal(copy.mutationConceptDelete(), copy.concept_delete);
  assert.equal(copy.mutationConceptSearchDelete(), copy.concept_search_delete);
  assert.equal(copy.mutationStatementInsert(), copy.statement_insert);
  Reflect.set(copy.state_revision.grant(), 'id', 'changed-copy-only');
  assert.equal(original.state_revision.grant().id, 'literature.nal-bootstrap.state-revision');
});

test('the original duplicate merge consumer clones the full resource aggregate', async t => {
  const f = await fixture(t), loaded = f.resources.length, copy = f.merge.clone();
  assert.notEqual(copy, f.merge); assert.notEqual(copy.bootstrap, f.merge.bootstrap);
  assert.equal(copy.packageKey(), f.key); assert.equal(f.resources.length, loaded);
  assert.deepEqual(copy.bootstrap.state_revision.grant(), f.merge.bootstrap.state_revision.grant());
});

test('query clone owns read and write handles and remains usable after the original grant changes', async t => {
  const f = await setup(t), loaded = f.resources.length, copy = f.queries.clone();
  assert.notEqual(copy, f.queries); assert.equal(copy.packageKey(), f.key); assert.equal(f.resources.length, loaded);
  const original = handles(f.queries), cloned = handles(copy);
  for (const name of ['read', 'write'] as const) {
    assert.notEqual(original[name], cloned[name]); assert.notEqual(original[name].grant(), cloned[name].grant());
    assert.deepEqual(original[name].grant(), cloned[name].grant()); assert.equal(original[name].sql(), cloned[name].sql());
  }
  Reflect.set(original.read.grant(), 'id', 'changed-original-only');
  assert.equal(cloned.read.grant().id, 'literature.nal-query-collections.read');
  await f.db.exec("INSERT INTO nal_query_collections VALUES(1,9007199254740993,'not-json',NULL,-3)");
  assert.deepEqual(await copy.readRaw(f.db), {revision: 9007199254740993n, definitionsJson: 'not-json', cacheJson: null, legacyImported: true});
});

test('raw query keeps exact revision, text and nullable cache without JSON decoding or transaction ownership', async t => {
  const f = await setup(t);
  await f.db.run('INSERT INTO nal_query_collections VALUES(1,?,?,?,?)', [9007199254740993n, 'not-json\0😀', 'also-not-json', 0n]);
  assert.deepEqual(await f.queries.readRaw(f.db), {revision: 9007199254740993n, definitionsJson: 'not-json\0😀', cacheJson: 'also-not-json', legacyImported: false});
  assert.equal(f.db.inTransaction, false);
  await f.db.exec('BEGIN'); await f.queries.readRaw(f.db); assert.equal(f.db.inTransaction, true);
});

test('required query singleton absence preserves original no-rows failure', async t => {
  const f = await setup(t);
  await assert.rejects(f.queries.readRaw(f.db), value => {
    const error = dataCause(value);
    assert.equal(error.code, 'plugin_data_sql_failed'); assert.equal(error.resourceId, 'literature.nal-query-collections.read');
    assert.equal(error.packageKey, f.key); assert.equal(error.resourceVersion, 1);
    return assertData(value, 'read', 'query_returned_no_rows');
  });
  assert.equal(f.db.inTransaction, false);
});

test('query takes the first row and does not decode an invalid later row', async t => {
  const f = await setup(t);
  const query = withRead(f.queries, f.sql("SELECT 7,'first',NULL,-2 UNION ALL SELECT 'invalid',NULL,3,NULL", ['I64', 'String', 'OptionalString', 'Bool']));
  assert.deepEqual(await query.readRaw(f.db), {revision: 7n, definitionsJson: 'first', cacheJson: null, legacyImported: true});
});

for (const [name, sql] of [
  ['revision', "SELECT 'text','[]',NULL,0"],
  ['definitions', 'SELECT 1,NULL,NULL,0'],
  ['cache', "SELECT 1,'[]',12,0"],
  ['legacy flag', "SELECT 1,'[]',NULL,NULL"],
] as const) test(`primitive ${name} mismatch retains the read conversion error`, async t => {
  const f = await setup(t), query = withRead(f.queries, f.sql(sql, ['I64', 'String', 'OptionalString', 'Bool']));
  await assert.rejects(query.readRaw(f.db), value => assertData(value, 'read', 'invalid_column_type'));
});

for (const cacheJson of [null, 'cache\0😀']) test(`CAS write preserves ${cacheJson === null ? 'SQL NULL' : 'cache text'} and caller transaction`, async t => {
  const f = await setup(t);
  await f.db.exec("INSERT INTO nal_query_collections VALUES(1,9007199254740993,'old','previous',0); BEGIN");
  assert.equal(await f.queries.updateIn(f.db, {...plan, cacheJson}, 9007199254740993n), 1n);
  assert.equal(f.db.inTransaction, true);
  assert.deepEqual(await f.queries.readRaw(f.db), {revision: 9007199254740994n, definitionsJson: plan.definitionsJson, cacheJson, legacyImported: true});
  await f.db.exec('ROLLBACK');
  assert.deepEqual(await f.queries.readRaw(f.db), {revision: 9007199254740993n, definitionsJson: 'old', cacheJson: 'previous', legacyImported: false});
});

test('stale query CAS affects no rows and does not write or settle the transaction', async t => {
  const f = await setup(t); await f.db.exec("INSERT INTO nal_query_collections VALUES(1,8,'old',NULL,0); BEGIN");
  assert.equal(await f.queries.updateIn(f.db, plan, 7n), 0n); assert.equal(f.db.inTransaction, true);
  assert.deepEqual(await f.queries.readRaw(f.db), {revision: 8n, definitionsJson: 'old', cacheJson: null, legacyImported: false});
});

test('query write requires the caller transaction and retains its diagnostic', async t => {
  const f = await setup(t);
  await assert.rejects(f.queries.updateIn(f.db, plan, 0n), value => assertData(value, 'validate', 'caller_transaction_missing'));
});

test('actual SQL prepare failure retains the resource diagnostic and physical original cause', async t => {
  const f = await setup(t); await f.db.exec('DROP TABLE nal_query_collections');
  await assert.rejects(f.queries.readRaw(f.db), value => {
    const error = dataCause(value); assert.equal(error.phase, 'prepare'); assert.equal(error.sqliteCode, 'SQLITE_ERROR');
    assert.ok(error.originalSqlFailure); assert.equal('originalSqlFailure' in error.toJSON(), false); return true;
  });
});

for (const mode of ['read', 'write'] as const) test(`unknown ${mode} resource failure propagates unchanged`, async t => {
  const f = await setup(t), sentinel = new Error('owned-task failure'), resource = handles(f.queries)[mode];
  Object.assign(resource, {grant() {throw sentinel;}});
  const action = mode === 'read' ? f.queries.readRaw(f.db) : f.queries.updateIn(f.db, plan, 0n);
  await assert.rejects(action, value => value === sentinel); assert.equal(f.db.inTransaction, false);
});

for (const mode of ['read', 'write'] as const) test(`typed ${mode} resource failure keeps the exact PluginDataError owner`, async t => {
  const f = await setup(t), sentinel = new PluginDataError('fixture_typed', 'synthetic bounded failure', f.key, 'fixture', 1, 'validate');
  Object.assign(handles(f.queries)[mode], {grant() {throw sentinel;}});
  await assert.rejects(mode === 'read' ? f.queries.readRaw(f.db) : f.queries.updateIn(f.db, plan, 0n), value => dataCause(value) === sentinel);
});
