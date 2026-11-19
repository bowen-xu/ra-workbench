import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {test, type TestContext} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import type {Input, Decision, HostResourceFile} from '@research-assistant/workbench-backend-sdk/writing-project';
import type {PaperReadingSource} from '../../src/ai/paper-reading-source.mts';
import {fixture as base, hash} from './writing-project-lifecycle-fixture.mts';
import {statements} from './writing-file-recovery-fixture.mts';
import {AppStore} from '../../src/storage/app-store.mts';
import {Binding} from '../../src/runtime-plugins/writing-projects/context.mts';
import {list} from '../../src/runtime-plugins/writing-projects/host-resources.mts';
import {listCurrent, Error as CatalogError} from '../../src/agent/resource-catalog.mts';
import {NativeHostError} from '../../src/runtime-plugins/native/diagnostics.mts';
import {RuntimePluginError} from '../../src/runtime-plugins/index.mts';

const items: readonly HostResourceFile[] = [{relativePath: 'main.tex', kind: 'tex', sha256: 'a'.repeat(64)},
  {relativePath: 'picture.png', kind: 'image', sha256: 'b'.repeat(64)}];
function native(cause: unknown, code: string): NativeHostError {
  assert.ok(cause instanceof CatalogError); assert.equal(cause.kind, 'Native'); assert.ok(cause.original instanceof NativeHostError);
  assert.equal(cause.original.code, code); return cause.original;
}
async function fixture(t: TestContext) {
  const f = await base(t), conversation = randomUUID();
  await f.db.exec("create table agent_conversations(id text primary key,archived integer default 0); create table agent_conversation_bindings(conversation_id text,resource_kind text,resource_id text)");
  await f.db.run('insert into agent_conversations(id) values(?1)', conversation);
  await f.db.run("insert into agent_conversation_bindings values(?1,'manuscript',?2)", conversation, f.id);
  await f.db.run("insert into manuscript_files values(?1,'main.tex','tex',15,?2,'now')", f.id, 'a'.repeat(64));
  const sql = statements['project-files.v1.sql']; assert.ok(sql);
  assert.equal(hash(sql), 'deebbd3b40405b9de6a1a5b44ec49903b0edffdbd9a173625497bd12fc539095');
  const resource = f.catalog.resource.bind(f.catalog);
  t.mock.method(f.catalog, 'resource', async (key: string, name: string) => {
    assert.equal(f.held, 0, 'package resources are loaded without a SQL guard');
    if (name === 'data/project-files.v1.sql') {assert.equal(key, f.key); return {bytes: Buffer.from(sql), mimeType: 'text/plain'};}
    return resource(key, name);
  });
  const store = await AppStore.forTestDatabase(f.database, path.join(f.directory, 'objects'));
  const binding = new Binding(f.service, f.catalog, f.key);
  f.setDecide(async input => {assert.equal(input.kind, 'hostFiles'); return {kind: 'hostFiles', items};});
  t.after(() => f.service.shutdown());
  const request = {conversationId: conversation, kind: 'manuscript', resourceId: f.id};
  return Object.assign(f, {store, binding, request, resource});
}

test('public manuscript resource route retains capture, released wait and original file projection', async t => {
  const f = await fixture(t), result = await listCurrent(f.store.withNativeWritingContext(f.binding), f.request);
  assert.equal(result.length, 1); assert.equal(result[0]?.label, 'main.tex'); assert.equal(result[0]?.input.type, 'mention');
  if (result[0]?.input.type === 'mention' && result[0].input.target.kind === 'file') {
    assert.equal(result[0].input.target.sourceUrl, `source://writings/${f.id}/main.tex`);
    assert.equal(result[0].input.target.revision, 'a'.repeat(64));
  }
  assert.deepEqual(f.inputs.map(input => input.kind), ['hostFiles']); assert.equal(f.held, 0); assert.equal(f.db.inTransaction, false);
  await f.service.shutdown();
});

test('changed file observations reject stale Native decisions after reacquiring the actual SQL guard', async t => {
  const f = await fixture(t);
  f.setDecide(async input => {assert.equal(input.kind, 'hostFiles'); assert.equal(f.held, 0);
    await f.database.withGuard(async guard => {await guard.raw.run("update manuscript_files set modified_at='changed' where manuscript_id=?1", f.id);});
    return {kind: 'hostFiles', items};
  });
  await assert.rejects(list(f.binding, f.store, f.request), cause => {
    const error = native(cause, 'plugin_data_snapshot_changed'); assert.equal(error.packageKey, f.key);
    assert.equal(error.instanceId, 'lifecycle-instance'); assert.equal(error.requestId, 'lifecycle-request-1');
    assert.equal(error.dataError?.phase, 'recheck'); assert.equal(error.dataError?.safeCause, 'writing_host_files_read_set_changed'); return true;
  });
  assert.equal(f.held, 0); assert.equal(f.db.inTransaction, false); await f.service.shutdown();
});

test('authorization is rechecked after Native wait before any file list can be returned', async t => {
  const f = await fixture(t);
  f.setDecide(async () => {await f.database.withGuard(async guard => {await guard.raw.run('delete from agent_conversation_bindings');}); return {kind: 'hostFiles', items};});
  await assert.rejects(list(f.binding, f.store, f.request), cause => cause instanceof CatalogError && cause.kind === 'Unbound');
  assert.equal(f.inputs.length, 1); assert.equal(f.held, 0); await f.service.shutdown();
});

test('caller mutation cannot replace the original owned resource request during a Native wait', async t => {
  const f = await fixture(t);
  f.setDecide(async () => {f.request.kind = 'paper'; return {kind: 'hostFiles', items};});
  const resources = await list(f.binding, f.store, f.request);
  assert.equal(resources.length, 1); assert.equal(resources[0]?.label, 'main.tex'); assert.equal(f.request.kind, 'paper');
  assert.equal(f.held, 0); await f.service.shutdown();
});

test('Native port cannot mutate the captured input to make a changed reply look identical', async t => {
  const f = await fixture(t);
  t.mock.method(f.service, 'projectDecision', async (_key: string, input: Input) => {
    Object.assign(input, {manuscriptId: randomUUID()});
    return {instanceId: 'mutated-instance', requestId: 'mutated-request', output: {input, decision: {kind: 'hostFiles', items}}};
  });
  await assert.rejects(list(f.binding, f.store, f.request), cause => {
    const error = native(cause, 'plugin_host_response_mismatch'); assert.equal(error.instanceId, 'mutated-instance'); assert.equal(error.requestId, 'mutated-request'); return true;
  });
  assert.equal(f.held, 0); await f.service.shutdown();
});

test('wrong finite decision kind retains original protocol mismatch identities', async t => {
  const f = await fixture(t); f.setDecide(async () => ({kind: 'rootKindAccepted', relativePath: 'main.tex'}));
  await assert.rejects(list(f.binding, f.store, f.request), cause => {const error = native(cause, 'plugin_host_response_mismatch'); assert.equal(error.requestId, 'lifecycle-request-1'); return true;});
  await f.service.shutdown();
});

for (const phase of ['capture', 'recheck'] as const) test('actual SQL refusal retains safe data diagnostics during ' + phase, async t => {
  const f = await fixture(t), deny = () => f.db.authorizer({default: 'allow', deny: [{action: sqlite3.READ, table: 'manuscript_files'}]});
  if (phase === 'capture') deny(); else f.setDecide(async () => {deny(); return {kind: 'hostFiles', items};});
  try {await assert.rejects(list(f.binding, f.store, f.request), cause => {
    const error = native(cause, 'storage_error'); assert.equal(error.dataError?.resourceId, 'writing.projects.files');
    assert.equal(error.dataError?.sqliteExtendedCode, 23); assert.equal(error.instanceId, phase === 'recheck' ? 'lifecycle-instance' : null);
    assert.equal(error.requestId, phase === 'recheck' ? 'lifecycle-request-1' : null); return true;
  });} finally {f.db.authorizer(null);}
  assert.equal(f.held, 0); assert.equal(f.inputs.length, phase === 'recheck' ? 1 : 0); await f.service.shutdown();
});

test('package admission failure keeps its original Native wrapper and releases the operation lease', async t => {
  const f = await fixture(t);
  t.mock.method(f.catalog, 'package', async () => {throw new RuntimePluginError('runtime_plugin_package_unknown', 'synthetic missing package');});
  await assert.rejects(list(f.binding, f.store, f.request), cause => {const error = native(cause, 'plugin_host_package_unavailable'); assert.equal(error.packageKey, f.key); return true;});
  assert.equal(f.inputs.length, 0); await f.service.shutdown();
});

test('resource digest failure remains a package diagnostic before capture or Native execution', async t => {
  const f = await fixture(t);
  t.mock.method(f.catalog, 'resource', async (key: string, name: string) => name === 'data/project-files.v1.sql' ? {bytes: Buffer.from('changed'), mimeType: 'text/plain'} : f.resource(key, name));
  await assert.rejects(list(f.binding, f.store, f.request), cause => {native(cause, 'runtime_plugin_data_digest_mismatch'); return true;});
  assert.equal(f.inputs.length, 0); assert.equal(f.held, 0); await f.service.shutdown();
});

test('stopping service reports original catalog Native error before loading package resources', async t => {
  const f = await fixture(t); await f.service.shutdown();
  await assert.rejects(list(f.binding, f.store, f.request), cause => {const error = native(cause, 'plugin_host_stopping'); assert.equal(error.packageKey, f.key); return true;});
  assert.equal(f.resources.length, 0); assert.equal(f.inputs.length, 0);
});

test('unexpected decision failure retains exact object identity and releases its real operation lease', async t => {
  const f = await fixture(t), error = new Error('synthetic unexpected decision failure');
  t.mock.method(f.service, 'projectDecision', async () => {throw error;});
  await assert.rejects(list(f.binding, f.store, f.request), cause => cause === error); await f.service.shutdown();
});

test('shutdown waits for the original project operation while its Native decision holds no SQL guard', async t => {
  const f = await fixture(t); let resume!: () => void, entered!: () => void;
  const gate = new Promise<void>(resolve => {resume = resolve;}), started = new Promise<void>(resolve => {entered = resolve;});
  f.setDecide(async () => {entered(); await gate; return {kind: 'hostFiles', items};});
  const pending = list(f.binding, f.store, f.request); await started; let stopped = false;
  const stopping = f.service.shutdown().then(() => {stopped = true;});
  try {await Promise.resolve(); assert.equal(stopped, false); assert.equal(f.held, 0);
    await f.database.withGuard(async guard => {assert.equal(guard.raw.inTransaction, false);});
  } finally {resume();}
  assert.equal((await pending).length, 1); await stopping; assert.equal(stopped, true); assert.equal(f.held, 0);
});

test('original immediate Ready branch returns its resources without requesting a Native decision', async t => {
  const f = await fixture(t), paper = randomUUID();
  await f.db.run("update agent_conversation_bindings set resource_kind='paper',resource_id=?1", paper);
  function unused(): never {throw new Error('unexpected source callback');}
  const source: PaperReadingSource = {attachmentPath: unused, prepare: unused, snapshotReady: unused, build: unused, persist: unused, load: unused,
    recanonicalize: unused, preview: unused, latest: async () => null, snapshotHash: unused, validationLatestSnapshot: unused, snapshotEvidenceRows: unused,
    itemGeometry: unused, frozenEvidenceBelongs: unused, saveImages: unused, validateImages: unused};
  assert.deepEqual(await list(f.binding, f.store.withTestPaperReadingSource(source), {...f.request, kind: 'paper', resourceId: paper}), []);
  assert.equal(f.inputs.length, 0); assert.equal(f.held, 0); await f.service.shutdown();
});
