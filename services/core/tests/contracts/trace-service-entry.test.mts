import assert from 'node:assert/strict';
import {test, type TestContext} from 'node:test';
import type {CatalogItem} from '@research-assistant/workbench-backend-sdk/catalog';
import type {CatalogSavePlan} from '@research-assistant/workbench-backend-sdk/catalog-save';
import {savePlanEncode, type Content} from '@research-assistant/workbench-backend-sdk/nal-query';
import {fixture as serviceFixture, rejected} from './import-service-execution-fixture.mts';
import {fixture as sqlFixture, fullPlan} from './metadata-duplicate-fixture.mts';
import {CatalogOutputSerde, type CatalogOutput} from '@research-assistant/workbench-backend-sdk/catalog';
import {Database} from '../../src/data-interface/database.mts';
import {NativeHostError} from '../../src/runtime-plugins/native/diagnostics.mts';

async function fixture(t: TestContext) {
  const sql = await sqlFixture(t), f = await serviceFixture(t, ['literature.nal-query-collections']);
  const database = Database.forCompatibilityFixture(sql.db), originalLock = database.lock.bind(database); let held = 0;
  t.mock.method(database, 'lock', async () => {const guard = await originalLock(), close = guard.close.bind(guard); held++; let closed = false; guard.close = async () => {try {await close();} finally {if (!closed) {closed = true; held--;}}}; return guard;});
  return {sql, f, database, assertUnlocked: () => {assert.equal(held, 0); assert.equal(sql.db.inTransaction, false);}};
}
function plan(): CatalogSavePlan {const value = fullPlan().plan.save; assert.equal(value.kind, 'planned'); if (value.kind !== 'planned') return assert.fail(); return value.plan;}
const projected: CatalogItem = {id: 'item', itemType: 'journalArticle', title: 'Synthetic paper', abstractText: '', issuedYear: 2025,
  containerTitle: '', conferenceName: '', proceedingsTitle: '', place: '', volume: '', issue: '', pages: '', doi: '', url: '', language: '', bibtexKey: '', rawBibtex: null,
  readingStatus: 'unread', creators: [], tags: [], attachments: [], projectIds: [], metadataSources: [], trashedAt: null, createdAt: 'synthetic', updatedAt: 'synthetic'};
const reply = (value: CatalogOutput): CatalogOutput => CatalogOutputSerde.decode(CatalogOutputSerde.encode(value));
function native(value: unknown) {assert.ok(value instanceof NativeHostError); return value;}

test('public catalog save and read execute the original SQL while retaining the same host owner', async t => {
  const {sql, f, database, assertUnlocked} = await fixture(t), value = fullPlan().plan.input.draft;
  f.respond(async input => {
    assertUnlocked();
    if (input.kind === 'prepareSave') {assert.equal(input.input.draft, value); return reply({kind: 'savePlan', outcome: {kind: 'planned', plan: plan()}});}
    assert.equal(input.kind, 'project'); if (input.kind !== 'project') return assert.fail();
    assert.deepEqual(input.input.request, {kind: 'get', id: 'item'}); assert.equal(input.input.items.length, 1);
    return reply({kind: 'projection', outcome: {kind: 'success', items: [projected]}});
  });
  assert.deepEqual(await f.owner.saveCatalog(database, f.key, value), projected);
  assert.equal((await sql.db.get("select title from bibliographic_items where id='item'"))?.title, projected.title);
  assert.equal((await sql.db.get("select item_id from literature_search where literature_search match 'synthetic'"))?.item_id, 'item');
  assert.deepEqual(await f.owner.readCatalog(database, f.key, {kind: 'get', id: 'item'}), [projected]);
  assert.deepEqual(f.calls.map(value => value.kind), ['prepareSave', 'project', 'project']); assertUnlocked();
  using host = f.owner.hostMutex.tryAcquire(); assert.ok(host); assert.equal(f.disposed(), 0);
});

test('public catalog save retains the committed result and original request after projection failure', async t => {
  const {sql, f, database, assertUnlocked} = await fixture(t);
  f.respond(async input => {assertUnlocked(); if (input.kind === 'prepareSave') return reply({kind: 'savePlan', outcome: {kind: 'planned', plan: plan()}}); throw f.host.error('synthetic_projection_failed', 'safe projection failure');});
  const error = native(await rejected(() => f.owner.saveCatalog(database, f.key, fullPlan().plan.input.draft)));
  assert.equal(error.code, 'synthetic_projection_failed'); assert.equal(error.packageKey, f.key); assert.equal(error.instanceId, f.instance); assert.equal(error.requestId, '2');
  assert.deepEqual(error.saveOutcome, {status: 'committed', itemId: 'item'});
  assert.equal((await sql.db.get("select title from bibliographic_items where id='item'"))?.title, projected.title); assertUnlocked();
});

test('public query collection reads and CAS consume the original status-tagged replies and exact revision', async t => {
  const {sql, f, database, assertUnlocked} = await fixture(t), content: Content = {definitions: [], cache: {some: {exact: 9007199254740993n}}, legacyImported: true};
  await sql.db.exec("create table nal_query_collections(id integer primary key,revision integer,definitions text,cache text,legacy_imported integer);insert into nal_query_collections values(1,9007199254740993,'[]',null,0)");
  f.respond(async input => {
    assertUnlocked();
    if (input.kind === 'readNalQueries') return reply({kind: 'nalQueries', outcome: {status: 'success', row: input.row}});
    assert.equal(input.kind, 'prepareNalQuerySave'); if (input.kind !== 'prepareNalQuerySave') return assert.fail(); assert.deepEqual(input.content, savePlanEncode(content));
    return reply({kind: 'nalQuerySavePlan', outcome: {status: 'planned', plan: savePlanEncode(content)}});
  });
  const original = await f.owner.readNalQueries(database, f.key); assert.equal(original.revision, 9007199254740993n);
  const saved = await f.owner.saveNalQueries(database, f.key, content, original.revision); assert.equal(saved.revision, original.revision + 1n); assert.deepEqual(saved.content, content);
  const conflict = native(await rejected(() => f.owner.saveNalQueries(database, f.key, content, original.revision)));
  assert.equal(conflict.code, 'invalid_input'); assert.equal(conflict.queryErrorKind, 'nal_query_cas_conflict'); assert.equal(conflict.queryExpectedRevision, original.revision); assert.deepEqual(conflict.queryOutcome, {status: 'rolledBack'});
  assert.deepEqual(await f.owner.readNalQueries(database, f.key), saved); assertUnlocked();
  using host = f.owner.hostMutex.tryAcquire(); assert.ok(host);
});

test('public query save preserves every original typed rejection before SQL dispatch', async t => {
  const {sql, f, database, assertUnlocked} = await fixture(t), content: Content = {definitions: [], cache: null, legacyImported: false};
  let begins = 0; const exec = sql.db.exec.bind(sql.db); t.mock.method(sql.db, 'exec', async (value: string) => {if (/^begin/iu.test(value)) begins++; return exec(value);});
  for (const [kind, message] of [['tooLarge', '查询缓存过大'], ['invalidDefinition', '查询集合格式无效'], ['invalidHierarchy', '查询目录存在循环或超过 16 个条件'], ['missingParent', '上级查询已不存在'], ['invalidOutputVariables', '输出变量无效，请从语句中选择'], ['invalidStructure', '关系数据结构无效']] as const) {
    f.respond(async input => {assertUnlocked(); assert.equal(input.kind, 'prepareNalQuerySave'); return reply({kind: 'nalQuerySavePlan', outcome: {status: 'rejected', reason: {kind}}});});
    const error = native(await rejected(() => f.owner.saveNalQueries(database, f.key, content, 17n)));
    assert.equal(error.code, 'invalid_input'); assert.equal(error.message, message); assert.equal(error.queryExpectedRevision, 17n); assert.deepEqual(error.queryOutcome, {status: 'notStarted'}); assert.equal(error.instanceId, f.instance); assert.equal(error.packageKey, f.key);
  }
  assert.equal(begins, 0); assert.equal(f.calls.length, 6); assertUnlocked();
});

test('public query read retains the original structured rejection rather than reporting a protocol mismatch', async t => {
  const {sql, f, database, assertUnlocked} = await fixture(t);
  await sql.db.exec("create table nal_query_collections(id integer primary key,revision integer,definitions text,cache text,legacy_imported integer);insert into nal_query_collections values(1,1,'null',null,0)");
  f.respond(async input => {assertUnlocked(); assert.equal(input.kind, 'readNalQueries'); return reply({kind: 'nalQueries', outcome: {status: 'rejected', reason: {kind: 'invalidStructure'}}});});
  const error = native(await rejected(() => f.owner.readNalQueries(database, f.key)));
  assert.equal(error.code, 'invalid_input'); assert.equal(error.message, '关系数据结构无效'); assert.equal(error.instanceId, f.instance); assert.equal(error.requestId, '1'); assert.equal(error.packageKey, f.key); assertUnlocked();
});
