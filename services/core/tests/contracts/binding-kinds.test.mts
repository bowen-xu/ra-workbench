// A conversation binding's kind is the kind of submission its session provides, as stored:
// Core names only the kinds whose sessions it provides itself, and a package declares the
// rest (plan 5.18, third step, fourth item; migration 245). For a kind a package provides
// Core does not look the binding's target up in a table of the domain. It asks the
// package before its own transaction whether a conversation may be bound to the resource,
// and the transaction then learns only that the answer was given. Core's own kinds are
// looked up as before and are never asked about. The package here records what it is
// asked and answers as told; its kind is one Core has never seen.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {CatalogError, CatalogMutationError, ConversationBindingSerde} from '@research-assistant/agent-core/conversation';
import {readShape} from '@research-assistant/workbench-backend-sdk/serde';
import {PluginDataError, PluginDeclaredError} from '../../src/plugin-data/errors.mts';
import {confirmBindingTarget, SessionKindProviders, type SessionKindRunner} from '../../src/agent/session-kinds.mts';
import {SqliteConversationCatalog} from '../../src/agent/repository/index.mts';
import {BindingDto, BindingDtoSerde} from '../../src/agent/catalog-commands.mts';
import {coreBindingTargetQuery} from '../../src/agent/binding-kinds.mts';
import {KIND as PACKAGE_KIND} from './package-kind-fixture.mts';
import {AppStore} from '../../src/storage/index.mts';
import {closeDatabase} from '../original/agent/catalog-child-original/sql-fixture.mts';
import {openDatabase, openManaged, temporary} from '../original/agent/command-tail-original/sql-fixture.mts';
import {populateDatabase} from '../original/agent/command-tail-original/reading-submission-fixture.mts';
import {sqlInteger} from '../original/agent/model-contracts-original/fixture.mts';
import {migrateThrough, raw} from '../original/agent/repository-catalog-original/fixture.mts';
import {MIGRATIONS} from '../../src/storage/migrations.mts';

const KIND = 'specimen:v2', PACKAGE = 'b'.repeat(64);
type Asked = {readonly operation: string; readonly payload: unknown};

/** A store over a logged database, with the providers of the kinds packages provide: the kind above, answered as `missing` names. */
async function storeWith(t: Parameters<typeof temporary>[0], missing: readonly string[], providers: 'package' | 'none' | 'failing' | 'own' = 'package'): Promise<{readonly store: AppStore; readonly asked: Asked[]}> {
  const root = temporary(t), sql = await openDatabase(join(root, 'binding-kinds.sqlite'));
  await populateDatabase(sql);
  const asked: Asked[] = [];
  const run: SessionKindRunner = async call => {
    asked.push({operation: call.operation, payload: structuredClone(call.payload)});
    if (providers === 'failing') throw new PluginDataError('plugin_backend_exited', 'the backend is gone', 'notStarted');
    if (call.operation !== 'confirm_specimen_scope') throw new Error('not asked');
    const resourceId = (call.payload as {readonly resourceId: string}).resourceId;
    if (missing.includes(resourceId)) throw new PluginDeclaredError('unbound', 'the package has no such resource', {});
    return null;
  };
  const kinds = providers === 'package' ? SessionKindProviders.new([{pluginId: 'sample-specimens', packageKey: PACKAGE,
    submissionKinds: [{kind: KIND, instructions: 'Synthetic specimen assistant.\n\n', check: {operation: 'confirm_specimen_scope', capability: 'specimen.sessions'}}]}], run).providers : null;
  const store = await AppStore.forTestDatabase(await openManaged(sql, join(root, 'log')), join(root, 'objects'));
  t.after(() => closeDatabase(store.sharedAgentConnection()));
  // `own`: the store keeps the providers the test-only constructor gives it, among them the stand-in for a kind a package provides.
  if (providers === 'own') return {store, asked};
  return {store: kinds === null ? store : store.withSessionKinds(kinds), asked};
}

const command = (resourceId: string) => ({operation_id: randomUUID(), id: randomUUID(), binding: {kind: KIND, resourceId}});
async function bindings(store: AppStore, conversation: string): Promise<readonly {readonly resource_kind: string; readonly resource_id: string}[]> {
  const guard = await store.connection();
  try {return await guard.raw.all('select resource_kind,resource_id from agent_conversation_bindings where conversation_id=?1', conversation) as never;} finally {await guard.close();}
}

test('a kind a package provides is bound by the package\'s answer, asked before the transaction', async t => {
  const {store, asked} = await storeWith(t, ['missing']);
  const catalog = SqliteConversationCatalog.fromAppStore(store), request = command('sample-1');
  const proof = await catalog.createBound(request);
  assert.deepEqual(asked, [{operation: 'confirm_specimen_scope', payload: {conversationId: null, resourceId: 'sample-1', submission: null}}]);
  assert.deepEqual(await bindings(store, request.id), [{resource_kind: KIND, resource_id: 'sample-1'}]);
  // The same operation is the same creation: the package is asked again, as the lookup inside the transaction was, and nothing is written twice.
  const {replayed, ...first} = proof, {replayed: again, ...same} = await catalog.createBound(request);
  assert.deepEqual([first, replayed, same, again], [first, false, first, true]);
  assert.equal(asked.length, 2);
  assert.deepEqual(await bindings(store, request.id), [{resource_kind: KIND, resource_id: 'sample-1'}]);
});

test('a resource the package does not have is not found, and nothing is written', async t => {
  const {store} = await storeWith(t, ['missing']);
  const request = command('missing');
  await assert.rejects(SqliteConversationCatalog.fromAppStore(store).createBound(request), (cause: unknown) => cause instanceof CatalogError && cause.code === 'NotFound');
  assert.deepEqual(await bindings(store, request.id), []);
  const guard = await store.connection();
  try {assert.equal((await guard.raw.get('select count(*) as n from agent_conversations where id=?1', request.id))?.n, 0);} finally {await guard.close();}
});

test('a kind no selected package provides cannot be bound', async t => {
  const {store, asked} = await storeWith(t, [], 'none');
  const request = command('sample-1');
  await assert.rejects(SqliteConversationCatalog.fromAppStore(store).createBound(request), (cause: unknown) => cause instanceof CatalogError && cause.code === 'Unavailable');
  assert.deepEqual(asked, []);
  assert.deepEqual(await bindings(store, request.id), []);
});

test('a package that fails around the operation leaves the catalog unavailable', async t => {
  const {store} = await storeWith(t, [], 'failing');
  await assert.rejects(SqliteConversationCatalog.fromAppStore(store).createBound(command('sample-1')), (cause: unknown) => cause instanceof CatalogError && cause.code === 'Unavailable');
});

test('rollback authority for the kind is given by the same answer', async t => {
  const {store, asked} = await storeWith(t, []);
  const catalog = SqliteConversationCatalog.fromAppStore(store), request = command('sample-1');
  await catalog.createBound(request);
  asked.length = 0;
  await catalog.authorizeRollback(request.id as never, randomUUID(), request.binding);
  assert.deepEqual(asked, [{operation: 'confirm_specimen_scope', payload: {conversationId: null, resourceId: 'sample-1', submission: null}}]);
});

test('Core\'s own kinds are looked up in its tables and are never asked about', async t => {
  const {store, asked} = await storeWith(t, []);
  // The kinds packages provide — the one above and the one of the test stand-in — have no table of Core's to look a target up in.
  for (const kind of [KIND, PACKAGE_KIND]) assert.equal(coreBindingTargetQuery(kind), undefined);
  for (const kind of ['note', 'readingNote']) assert.equal(typeof coreBindingTargetQuery(kind), 'string');
  // A store without the package that provides a kind cannot bind it.
  await assert.rejects(confirmBindingTarget(store.withSessionKinds(undefined).sessionKinds(), {kind: PACKAGE_KIND, resourceId: 'missing-item'}), (cause: unknown) => cause instanceof Error && cause.message === 'unavailable');
  assert.equal(await confirmBindingTarget(store.sessionKinds(), {kind: 'note', resourceId: 'missing-page'}), false);
  // A page of Core's own: bound without a package, refused when the page is not there.
  const guard = await store.connection();
  try {await guard.raw.exec('BEGIN'); await guard.raw.exec("insert into note_pages(id,title,created_at,updated_at) values ('page-1','Page','now','now')"); await guard.raw.exec('COMMIT');} finally {await guard.close();}
  const catalog = SqliteConversationCatalog.fromAppStore(store), present = {operation_id: randomUUID(), id: randomUUID(), binding: {kind: 'note', resourceId: 'page-1'}};
  await catalog.createBound(present);
  assert.deepEqual(await bindings(store, present.id), [{resource_kind: 'note', resource_id: 'page-1'}]);
  await assert.rejects(catalog.createBound({...present, operation_id: randomUUID(), id: randomUUID(), binding: {kind: 'note', resourceId: 'missing-page'}}),
    // Core's own lookup fails inside the transaction, as it always did.
    (cause: unknown) => cause instanceof CatalogMutationError && cause.failure instanceof CatalogError && cause.failure.code === 'NotFound');
  assert.deepEqual(asked, []);
});

test('the kind the test stand-in provides is bound by its answer, as every other package kind', async t => {
  // Since the fourth step of plan 5.18 no kind a package provides is looked up in a table of the domain: a store of a
  // test answers with the stand-in (`package-kind-fixture.mts`) the way the package's operation does.
  const {store} = await storeWith(t, [], 'own');
  const guard = await store.connection();
  try {
    await guard.raw.exec('BEGIN');
    await guard.raw.exec("insert into research_projects(id,title,summary,created_at) values ('project','fixture','','now')");
    await guard.raw.exec("insert into manuscripts(id,project_id,title,root_path,created_at,updated_at) values ('draft-1','project','Draft','main.tex','now','now')");
    await guard.raw.exec('COMMIT');
  } finally {await guard.close();}
  const catalog = SqliteConversationCatalog.fromAppStore(store), request = {operation_id: randomUUID(), id: randomUUID(), binding: {kind: PACKAGE_KIND, resourceId: 'draft-1'}};
  await catalog.createBound(request);
  assert.deepEqual(await bindings(store, request.id), [{resource_kind: PACKAGE_KIND, resource_id: 'draft-1'}]);
  // The package has no such resource: not found, and nothing is written.
  const missing = {...request, operation_id: randomUUID(), id: randomUUID(), binding: {kind: PACKAGE_KIND, resourceId: 'missing-draft'}};
  await assert.rejects(catalog.createBound(missing), (cause: unknown) => cause instanceof CatalogError && cause.code === 'NotFound');
  assert.deepEqual(await bindings(store, missing.id), []);
});

test('the command and the wire take a kind of the declared shape and refuse any other', () => {
  for (const kind of [KIND, 'note', 'readingNote', 'A', 'a'.repeat(64)]) {
    assert.deepEqual(BindingDtoSerde.decode(BindingDtoSerde.encode(new BindingDto(kind, 'r1'))).decode(), {kind, resourceId: 'r1'});
    assert.equal(ConversationBindingSerde.decode(ConversationBindingSerde.encode({kind, resourceId: 'r1'})).kind, kind);
    assert.equal((readShape(BindingDtoSerde.shape, {kind, resourceId: 'r1'}) as BindingDto).kind, kind);
  }
  for (const kind of ['', '1a', ' note', 'not a kind', 'note/', 'noté', 'a'.repeat(65)]) {
    assert.throws(() => BindingDtoSerde.encode(new BindingDto(kind, 'r1')));
    assert.throws(() => ConversationBindingSerde.encode({kind, resourceId: 'r1'}));
    assert.throws(() => readShape(BindingDtoSerde.shape, {kind, resourceId: 'r1'}));
  }
});

test('the binding tables keep a stored kind to the declared shape', async t => {
  const {store} = await storeWith(t, []);
  const guard = await store.connection();
  const db = guard.raw;
  try {
    const child = randomUUID(), parent = randomUUID(), conversation = async () => {const id = randomUUID(); await db.run("insert into agent_conversations(id,title) values (?1,'Kinds')", [id]); return id;};
    await db.run("insert into agent_conversations(id,title) values (?1,'Kinds'),(?2,'Kinds')", [child, parent]);
    for (const kind of [KIND, 'note', 'readingNote']) {
      await db.run('insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values (?1,?2,?3)', [child, kind, 'r1']);
      await db.run('insert into agent_conversation_forks(child_id,parent_id,through_turn_id,parent_end_seq,resource_kind,resource_id) values (?1,?2,?3,1,?4,?5)', [await conversation(), parent, randomUUID(), kind, 'r1']);
    }
    for (const kind of ['', '1a', 'pap er', 'a'.repeat(65), 'papä']) {
      await assert.rejects(db.run('insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values (?1,?2,?3)', [child, kind, 'r2']));
      await assert.rejects(db.run('insert into agent_conversation_forks(child_id,parent_id,through_turn_id,parent_end_seq,resource_kind,resource_id) values (?1,?2,?3,1,?4,?5)', [await conversation(), parent, randomUUID(), kind, 'r1']));
    }
    assert.equal((await db.get('select count(*) as n from agent_conversation_bindings where conversation_id=?1', child))?.n, 3);
    assert.equal((await db.get('select count(*) as n from agent_conversation_forks where parent_id=?1', parent))?.n, 3);
    assert.equal((await db.get("select count(*) as n from sqlite_master where name in ('agent_conversation_bindings_resource_idx','agent_conversation_forks_parent')"))?.n, 2);
  } finally {await guard.close();}
});

test('migration 245 preserves bindings, lineage and foreign-key policies, and opens the kind', async () => {
  const db = await raw(); await migrateThrough(db, 244);
  const migration = MIGRATIONS.find(value => value.version === 245); assert.ok(migration); assert.equal(migration.foreignKeysDisabled, true);
  await db.exec("insert into agent_conversations(id,title) values ('parent','Parent'),('child','Child');\n        insert into agent_conversation_bindings values ('parent','note','original','original-time');\n        insert into agent_conversation_forks values ('child','parent','turn',5,'note','original','fork-time');");
  await db.exec('BEGIN DEFERRED'); await db.exec(migration.sql); await db.exec('COMMIT');
  const original = (await db.get('select * from agent_conversation_bindings'))!;
  assert.deepEqual(Object.values(original), ['parent', 'note', 'original', 'original-time']);
  const lineage = Object.values((await db.get('select * from agent_conversation_forks'))!); lineage[3] = sqlInteger(lineage[3]);
  assert.deepEqual(lineage, ['child', 'parent', 'turn', 5n, 'note', 'original', 'fork-time']);
  // The kind has the shape a package may declare, and nothing else.
  await db.run("insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values ('child','specimen:v2','retained')");
  await db.run("insert into agent_conversation_forks(child_id,parent_id,through_turn_id,parent_end_seq,resource_kind,resource_id) values ('child','parent','turn-2',5,'specimen:v2','retained') on conflict do nothing");
  for (const kind of ['unknown kind', '1kind', 'kind/x', 'a'.repeat(65)]) {
    await assert.rejects(db.run("insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values ('child',?1,'other')", [kind]));
    await assert.rejects(db.run("insert into agent_conversation_forks(child_id,parent_id,through_turn_id,parent_end_seq,resource_kind,resource_id) values ('child','parent','turn-3',5,?1,'other') on conflict do nothing", [kind]));
  }
  // A forked parent is not deleted while its lineage names it; a deleted child takes its lineage and bindings with it.
  await assert.rejects(db.run("delete from agent_conversations where id='parent'"));
  await db.run("delete from agent_conversations where id='child'");
  assert.equal((await db.get('select count(*) as n from agent_conversation_forks'))?.n, 0);
  assert.equal((await db.get('select count(*) as n from agent_conversation_bindings'))?.n, 1);
  assert.deepEqual(await db.all('pragma foreign_key_check'), []);
});
