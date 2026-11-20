import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdir, mkdtemp, rm} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {test, type TestContext} from 'node:test';
import {setImmediate} from 'node:timers/promises';
import {AppStore} from '../../src/storage/app-store.mts';
import {PRODUCTION_IDENTIFIER} from '../../src/storage/environment.mts';
import {RuntimeEvents} from '../../src/runtime-events.mts';
import {sources} from '../../src/app/core-sources.mts';
import {openNoteProjectionRuntime} from '../../src/notes/catalog/node-runtime.mts';
import * as catalog from '../../src/app/literature-catalog-check/fixture.mts';
import * as bootstrap from '../../src/app/literature-catalog-check/nal-bootstrap-check/fixture.mts';
import {observeNotes} from '../../src/app/literature-catalog-check/nal-annotation-check/failures.mts';
import {createPageWithPaperIn} from '../../src/notes/index.mts';
import {deferredTransaction} from '../../src/notes/transaction.mts';
import {Backend} from '../../src/system-documents/backend.mts';
import {AgentCancellation} from '../../src/agent/cancellation.mts';
import {insertIn} from '../../src/agent/repository/submissions.mts';
import {integer} from '../../src/storage/sql-values.mts';

async function fixture(t: TestContext) {
  const root = fileURLToPath(new URL('../../../../.tmp/app-sql-owner/', import.meta.url));
  await mkdir(root, {recursive: true});
  const directory = await mkdtemp(path.join(root, 'store-')), projection = await openNoteProjectionRuntime();
  let store: AppStore;
  try {
    store = await AppStore.open({identifier: PRODUCTION_IDENTIFIER, isDebugBuild: false, usesDevelopmentData: false,
      appDataDirectory: () => path.join(directory, 'data'), appConfigurationDirectory: () => path.join(directory, 'configuration'),
      runtimeEvents: new RuntimeEvents(() => {}),
    }, {...sources(), noteProjectionRuntime: projection});
  } catch (cause) {projection.close(); await rm(directory, {recursive: true, force: true}); throw cause;}
  t.after(async () => {
    try {await store.sharedAgentConnection().close();}
    finally {projection.close(); await rm(directory, {recursive: true, force: true});}
  });
  return store;
}

test('original catalog fixture uses the borrowed SQL connection and releases its guard', async t => {
  const store = await fixture(t); await catalog.seed(store);
  const db = await store.connection();
  try {
    assert.equal(integer((await db.raw.get('select count(*) as count from bibliographic_items'))?.count), 4n);
    assert.equal((await db.raw.get("select title from bibliographic_items where id='paper-new'"))?.title, 'Needle 新题录');
    assert.equal(db.raw.inTransaction, false);
  } finally {await db.close();}
});

test('original note observer sees real trigger calls including rolled-back insertion attempts', async t => {
  const store = await fixture(t), attempts = await observeNotes(store), db = await store.connection();
  try {
    await deferredTransaction(db.raw, tx => createPageWithPaperIn(tx, {title: 'retained', parentPageId: null, parentBlockPosition: null}, null, null));
    const cause = new Error('rollback after actual insert');
    await assert.rejects(deferredTransaction(db.raw, async tx => {
      await createPageWithPaperIn(tx, {title: 'rolled back', parentPageId: null, parentBlockPosition: null}, null, null); throw cause;
    }), error => error === cause);
    assert.equal(Atomics.load(attempts, 0), 2n);
    assert.equal(integer((await db.raw.get('select count(*) as count from note_pages'))?.count), 1n);
  } finally {await db.close();}
});

test('original bootstrap fixture retains its Core note and exposes its real SQL queue observer', async t => {
  const store = await fixture(t), [note, attempts] = await bootstrap.seed(store);
  assert.ok(await bootstrap.note(store, note));
  const db = await store.connection();
  try {
    assert.equal(Atomics.load(attempts, 0), 0n);
    await db.raw.get('select observe_bootstrap_cli_queue()');
    assert.equal(Atomics.load(attempts, 0), 1n);
  } finally {await db.close();}
});

test('system document read records the exact snapshot once and releases its SQL guard', async t => {
  const store = await fixture(t), db = await store.connection(), conversation = randomUUID();
  let record;
  try {
    await db.raw.run("insert into agent_conversations(id,title) values(?1,'Builtin read')", conversation);
    record = await insertIn(db.raw, conversation, randomUUID(), {text: 'read', userInput: [], skillInstructions: [],
      model: {providerId: 'synthetic', modelId: 'synthetic', revision: null}, reasoningEffort: null, serviceTier: null,
      remoteCompactionV2: null, context: [], instructions: [], instructionConfigs: [], skills: []});
  } finally {await db.close();}
  const cancellation = new AgentCancellation(), backend = new Backend(store, record, cancellation), source = 'source://agents/prompts/structured-task.md';
  const snapshot = await backend.read(source, false, true);
  assert.deepEqual(await backend.read(source, false, true), snapshot);
  const check = await store.connection();
  try {
    const rows = await check.raw.all('select path,version,snapshot_json from agent_text_read_scopes where conversation_id=?1', conversation);
    assert.equal(rows.length, 1); const row = rows[0]; assert.ok(row);
    assert.equal(row.path, source); assert.equal(row.version, snapshot.version);
    assert.equal(typeof row.snapshot_json, 'string');
    assert.deepEqual(JSON.parse(String(row.snapshot_json)), snapshot);
  } finally {await check.close();}
  const after = `${snapshot.text}\nApproved synthetic rule.\n`, writing = backend.commit('exact-approval', [{path: source, destination: null, before: snapshot, after, edits: []}]);
  writing.catch(() => {});
  try {
    const approvals = store.systemDocumentApprovals(), end = Date.now() + 2000;
    let requests = approvals.pending(conversation);
    while (requests.length === 0 && Date.now() < end) {await setImmediate(); requests = approvals.pending(conversation);}
    assert.equal(requests.length, 1); const request = requests[0]; assert.ok(request);
    assert.equal(request.conversationId, record.conversation_id); assert.equal(request.before, snapshot.text); assert.equal(request.after, after);
    assert.throws(() => approvals.decide(randomUUID(), request.id, true), /不属于当前对话/u);
    assert.equal((await backend.read(source, false, false)).text, snapshot.text);
    approvals.decide(conversation, request.id, true);
    const result = await writing;
    assert.equal(result[0]?.status, 'applied'); assert.equal((await backend.read(source, false, false)).text, after);
    assert.deepEqual(await backend.query('exact-approval'), result);
    assert.deepEqual(await backend.commit('exact-approval', []), result);
  } finally {await cancellation.cancel(); await writing.catch(() => {});}
});
