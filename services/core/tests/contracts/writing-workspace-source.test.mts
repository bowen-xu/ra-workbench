import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {test, type TestContext} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import {DocumentCheckpointSerde, type CheckpointRecord} from '@research-assistant/workbench-backend-sdk/writing-checkpoint';
import type {Input, Decision} from '@research-assistant/workbench-backend-sdk/writing-project';
import type {WorkspaceIdentity} from '@research-assistant/agent-core/workspace';
import {fixture as base, hash} from './writing-project-lifecycle-fixture.mts';
import {statements} from './writing-file-recovery-fixture.mts';
import {AppStore} from '../../src/storage/app-store.mts';
import type {Connection} from '../../src/storage/connection.mts';
import {Binding} from '../../src/runtime-plugins/writing-projects/context.mts';
import {WorkspaceSource} from '../../src/runtime-plugins/writing-projects/context/workspace/source.mts';
import {withSource} from '../../src/runtime-plugins/writing-projects/context/workspace.mts';
import {WorkerRetention} from '../../src/agent/repository/catalog/worker-retention.mts';
import {WritingSubmissionError, WritingNativeError} from '../../src/agent/writing-submission.mts';
import {Error as WorkspaceError} from '../../src/agent/writing-submission/workspace.mts';
import {NativeHostError, NativeProfile} from '../../src/runtime-plugins/native/index.mts';
import {RuntimePluginError} from '../../src/runtime-plugins/index.mts';
import {Flow} from '../../src/ai/structured-resource-validation/flow.mts';

/** Byte-preserved fixed SQL from the archived public writing package. No private decisions. */
const sql: Readonly<Record<string, string>> = {...statements,
  'project-context-current-file.v1.sql': "select sha256 from manuscript_files where manuscript_id=?1 and relative_path=?2 and file_kind in ('tex','bib','style')",
  'project-checkpoint-read.v1.sql': 'select revision, checkpoint_json from writing_document_checkpoints\n         where manuscript_id = ?1 and relative_path = ?2\n',
  'project-checkpoint-paths.v1.sql': 'select relative_path from writing_document_checkpoints where manuscript_id = ?1 order by relative_path\n',
  'project-checkpoint-upsert.v1.sql': "insert into writing_document_checkpoints (manuscript_id, relative_path, revision, checkpoint_json, updated_at)\n         values (?1, ?2, ?3, ?4, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))\n         on conflict(manuscript_id, relative_path) do update set\n         revision = excluded.revision, checkpoint_json = excluded.checkpoint_json, updated_at = excluded.updated_at\n",
};
function submission(cause: unknown): WritingSubmissionError {
  assert.ok(cause instanceof WorkspaceError); assert.equal(cause.kind, 'Submission');
  assert.ok(cause.original instanceof WritingSubmissionError); return cause.original;
}
function native(cause: unknown, code: string): NativeHostError {
  const error = submission(cause); assert.equal(error.kind, 'Native'); assert.ok(error.original instanceof WritingNativeError);
  assert.equal(error.original.original.code, code); return error.original.original;
}
async function fixture(t: TestContext) {
  const f = await base(t), binding = new Binding(f.service, f.catalog, f.key);
  const store = await AppStore.forTestDatabase(f.database, path.join(f.directory, 'objects'));
  const operation = randomUUID(), identity: WorkspaceIdentity = {lease_id: randomUUID(), conversation_id: randomUUID(), turn_id: randomUUID(), environment_id: randomUUID()};
  const record: CheckpointRecord = {revision: 1n, checkpoint: {schemaVersion: 1, manuscriptId: f.id, relativePath: 'main.tex', version: 2n,
    content: '原编辑正文 🧪', reviewBaseline: '基线', savedSha256: hash('original source'), savedVersion: 1n, operations: [], saveIntent: null, editorReceipt: null}};
  await f.db.exec('create table writing_document_checkpoints(manuscript_id text,relative_path text,revision integer,checkpoint_json text,updated_at text,primary key(manuscript_id,relative_path))');
  await f.db.run("insert into manuscript_files values(?1,'main.tex','tex',15,?2,'original')", f.id, hash('original source'));
  const resource = f.catalog.resource.bind(f.catalog);
  t.mock.method(f.catalog, 'resource', async (key: string, name: string) => {
    const bytes = sql[name.replace(/^data\//u, '')];
    if (bytes !== undefined) {assert.equal(key, f.key); return {bytes: Buffer.from(bytes), mimeType: 'text/plain'};}
    return resource(key, name);
  });
  async function decide(input: Input): Promise<Decision> {
    if (input.kind === 'checkpoint' && input.input.phase === 'read') {
      const row = input.input.rows.rows[0];
      if (row === undefined) return {kind: 'checkpoint', decision: {phase: 'read', record: null}};
      const [revision, json] = row; assert.ok(revision?.kind === 'integer' && json?.kind === 'text');
      return {kind: 'checkpoint', decision: {phase: 'read', record: {
        revision: revision.value, checkpoint: DocumentCheckpointSerde.decode(Buffer.from(json.value)),
      }}};
    }
    if (input.kind === 'context' && input.input.phase === 'project') return {kind: 'context', decision: {phase: 'projectAccepted'}};
    if (input.kind === 'listFiles') return {kind: 'files', files: [{manuscriptId: f.id, relativePath: 'main.tex', kind: 'tex', sizeBytes: 15n, sha256: hash('original source'), modifiedAt: 'original'}]};
    throw new Error('unexpected finite input ' + input.kind);
  }
  f.setDecide(decide);
  async function run<T>(source: WorkspaceSource, attempt: (source: WorkspaceSource, db: Connection) => Promise<T>): Promise<T> {
    await using retention = new WorkerRetention();
    return await withSource(binding, store, source, retention, async (_store, current) => f.database.withGuard(async guard => {
      await guard.raw.exec('begin immediate');
      try {const value = await attempt(current, guard.raw); await guard.raw.exec('commit'); return value;}
      catch (cause) {await guard.raw.exec('rollback'); throw cause;}
    }));
  }
  async function save() {await f.db.run('insert into writing_document_checkpoints values(?1,?2,?3,?4,?5)', f.id, 'main.tex', record.revision, Buffer.from(DocumentCheckpointSerde.encode(record.checkpoint)).toString('utf8'), 'original');}
  t.after(() => f.service.shutdown());
  return Object.assign(f, {binding, store, operation, identity, record, resource, run, save, decide});
}

test('workspace checkpoint read replays its actual SQL capture after a released Native wait', async t => {
  const f = await fixture(t), source = WorkspaceSource.empty(f.binding, f.operation);
  assert.equal(await f.run(source, (s, db) => s.checkpoint(db, f.id, 'main.tex')), null);
  assert.equal(f.inputs.length, 1); const input = f.inputs[0]; assert.ok(input?.kind === 'checkpoint'); assert.equal(input.input.phase, 'read');
  assert.equal(f.held, 0); assert.equal(f.db.inTransaction, false); await f.service.shutdown();
});

test('checkpoint results are cloned from the retained response before returning to a consumer', async t => {
  const f = await fixture(t); await f.save();
  const result = await f.run(WorkspaceSource.empty(f.binding, f.operation), async (s, db) => {
    const first = await s.checkpoint(db, f.id, 'main.tex'); assert.ok(first); Object.assign(first.checkpoint, {content: 'mutated by consumer'});
    s.begin(); return s.checkpoint(db, f.id, 'main.tex');
  });
  assert.deepEqual(result, f.record); assert.equal(f.inputs.length, 1); await f.service.shutdown();
});

test('checkpoint rejection retains the original request, operation and bounded rejection diagnostics', async t => {
  const f = await fixture(t); f.setDecide(async () => ({kind: 'checkpoint', decision: {phase: 'rejected', reason: 'checkpointConflict'}}));
  await assert.rejects(f.run(WorkspaceSource.empty(f.binding, f.operation), (s, db) => s.checkpoint(db, f.id, 'main.tex')), cause => {
    const error = native(cause, 'checkpoint_conflict'); assert.equal(error.instanceId, 'lifecycle-instance'); assert.equal(error.requestId, 'lifecycle-request-1'); assert.equal(error.operationId, f.operation); return true;
  });
  assert.equal(f.held, 0); await f.service.shutdown();
});

test('a changed SQL checkpoint prefix requests another decision instead of accepting stale content', async t => {
  const f = await fixture(t); await f.save(); let replies = 0;
  const changed: CheckpointRecord = {...f.record, revision: 2n, checkpoint: {...f.record.checkpoint, content: 'second checkpoint'}};
  f.setDecide(async input => {
    const result = await f.decide(input);
    if (replies++ === 0) await f.database.withGuard(async guard => {await guard.raw.run('update writing_document_checkpoints set revision=?1,checkpoint_json=?2', changed.revision, Buffer.from(DocumentCheckpointSerde.encode(changed.checkpoint)).toString('utf8'));});
    return result;
  });
  const result = await f.run(WorkspaceSource.empty(f.binding, f.operation), (s, db) => s.checkpoint(db, f.id, 'main.tex'));
  assert.deepEqual(result, changed); assert.equal(replies, 2); assert.equal(f.held, 0); await f.service.shutdown();
});

test('a record matching its raw SQL row still must match the requested manuscript identity', async t => {
  const f = await fixture(t); Object.assign(f.record.checkpoint, {manuscriptId: randomUUID()}); await f.save();
  await assert.rejects(f.run(WorkspaceSource.empty(f.binding, f.operation), (s, db) => s.checkpoint(db, f.id, 'main.tex')), cause => {
    const error = native(cause, 'plugin_host_response_mismatch'); assert.equal(error.requestId, 'lifecycle-request-1'); assert.equal(error.operationId, f.operation); return true;
  }); await f.service.shutdown();
});

test('actual checkpoint SQL refusal preserves the safe resource identity and SQLite status', async t => {
  const f = await fixture(t); f.db.authorizer({default: 'allow', deny: [{action: sqlite3.READ, table: 'writing_document_checkpoints'}]});
  try {await assert.rejects(f.run(WorkspaceSource.empty(f.binding, f.operation), (s, db) => s.checkpoint(db, f.id, 'main.tex')), cause => {
    const error = native(cause, 'storage_error'); assert.equal(error.dataError?.resourceId, 'writing.projects.checkpoint-read'); assert.equal(error.dataError?.sqliteExtendedCode, 23); return true;
  });} finally {f.db.authorizer(null);}
  assert.equal(f.inputs.length, 0); assert.equal(f.held, 0); await f.service.shutdown();
});

test('original finite scope failure remains Context without package access or a Native wait', async t => {
  const f = await fixture(t), source = WorkspaceSource.new(f.binding, f.operation, {manuscriptId: f.id, buffers: []});
  await assert.rejects(f.run(source, (s, db) => s.capture(db, f.manuscripts, {...f.identity, turn_id: '00000000-0000-0000-0000-000000000000'})), cause => {
    const error = submission(cause); assert.equal(error.kind, 'Context'); assert.equal(error.original, 'invalidInput'); return true;
  });
  assert.equal(f.inputs.length, 0); assert.equal(f.resources.length, 0); await f.service.shutdown();
});

test('capture keeps the owned editor input across project and file pauses before reading actual disk bytes', async t => {
  const f = await fixture(t), text = '编辑正文 中文 🧪', request = {manuscriptId: f.id, buffers: [{path: 'main.tex', expectedDiskSha256: hash('original source'), editor: {session_id: randomUUID(), revision: randomUUID()}, text}]};
  const source = WorkspaceSource.new(f.binding, f.operation, request); request.buffers[0]!.text = 'caller mutation';
  const snapshot = await f.run(source, (s, db) => s.capture(db, f.manuscripts, f.identity));
  assert.equal(Buffer.from(snapshot.inputs[0]!.bytes).toString('utf8'), text); assert.equal(snapshot.manifest.files[0]?.source.revision, 'sha256:' + hash('original source'));
  assert.deepEqual(f.inputs.map(input => input.kind), ['context', 'listFiles']); assert.equal(f.held, 0); await f.service.shutdown();
});

test('post-decision disk hash conflict stays an original Context failure', async t => {
  const f = await fixture(t); await f.db.run("update manuscript_files set sha256=?1", 'a'.repeat(64));
  // The finite reply preserves the registered value, so physical capture must reject it.
  f.setDecide(async input => input.kind === 'context' ? {kind: 'context', decision: {phase: 'projectAccepted'}} : {kind: 'files', files: [{manuscriptId: f.id, relativePath: 'main.tex', kind: 'tex', sizeBytes: 15n, sha256: 'a'.repeat(64), modifiedAt: 'original'}]});
  await assert.rejects(f.run(WorkspaceSource.new(f.binding, f.operation, {manuscriptId: f.id, buffers: []}), (s, db) => s.capture(db, f.manuscripts, f.identity)), cause => {
    const error = submission(cause); assert.equal(error.kind, 'Context'); assert.equal(error.original, 'conflict'); return true;
  }); await f.service.shutdown();
});

test('Native context refusal keeps its original display message and source request identity', async t => {
  const f = await fixture(t); f.setDecide(async () => ({kind: 'context', decision: {phase: 'rejected', reason: 'conflict'}}));
  await assert.rejects(f.run(WorkspaceSource.new(f.binding, f.operation, {manuscriptId: f.id, buffers: []}), (s, db) => s.capture(db, f.manuscripts, f.identity)), cause => {
    const error = native(cause, 'plugin_host_source_rejected'); assert.equal(error.message, 'writing context changed; refresh its snapshot');
    assert.equal(error.instanceId, 'lifecycle-instance'); assert.equal(error.requestId, 'lifecycle-request-1'); return true;
  }); assert.equal(f.held, 0); await f.service.shutdown();
});

test('missing package admission maps through the actual Native wrapper before any decision', async t => {
  const f = await fixture(t); t.mock.method(f.catalog, 'package', () => {throw new RuntimePluginError('runtime_plugin_package_unknown', 'synthetic absent package');});
  await assert.rejects(f.run(WorkspaceSource.empty(f.binding, f.operation), (s, db) => s.checkpoint(db, f.id, 'main.tex')), cause => {
    const error = native(cause, 'plugin_host_package_unavailable'); assert.equal(error.packageKey, f.key); assert.equal(error.operationId, f.operation); return true;
  }); assert.equal(f.inputs.length, 0); await f.service.shutdown();
});

test('resource digest refusal retains the actual resource error without attempting Native execution', async t => {
  const f = await fixture(t), resource = f.catalog.resource.bind(f.catalog);
  t.mock.method(f.catalog, 'resource', async (key: string, name: string) => name === 'data/project-checkpoint-read.v1.sql' ? {bytes: Buffer.from('changed'), mimeType: 'text/plain'} : resource(key, name));
  await assert.rejects(f.run(WorkspaceSource.empty(f.binding, f.operation), (s, db) => s.checkpoint(db, f.id, 'main.tex')), cause => {native(cause, 'runtime_plugin_data_digest_mismatch'); return true;});
  assert.equal(f.inputs.length, 0); await f.service.shutdown();
});

test('unexpected decision exceptions preserve their identity while releasing the actual operation lease', async t => {
  const f = await fixture(t), unexpected = new Error('unexpected decision port exception');
  t.mock.method(f.service, 'projectDecision', async () => {throw unexpected;});
  await assert.rejects(f.run(WorkspaceSource.empty(f.binding, f.operation), (s, db) => s.checkpoint(db, f.id, 'main.tex')), cause => cause === unexpected);
  assert.equal(f.held, 0); await f.service.shutdown();
});

test('unexpected resource exceptions are not invented into Native protocol diagnostics', async t => {
  const f = await fixture(t), unexpected = new Error('unexpected resource port exception'), resource = f.catalog.resource.bind(f.catalog);
  t.mock.method(f.catalog, 'resource', async (key: string, name: string) => {if (name === 'data/project-checkpoint-read.v1.sql') throw unexpected; return resource(key, name);});
  await assert.rejects(f.run(WorkspaceSource.empty(f.binding, f.operation), (s, db) => s.checkpoint(db, f.id, 'main.tex')), cause => cause === unexpected);
  assert.equal(f.inputs.length, 0); assert.equal(f.held, 0); await f.service.shutdown();
});

test('known resource failures still gain the original package and resource identities', async t => {
  const f = await fixture(t), expected = new RuntimePluginError('synthetic_resource_unavailable', 'bounded resource failure'), resource = f.catalog.resource.bind(f.catalog);
  t.mock.method(f.catalog, 'resource', async (key: string, name: string) => {if (name === 'data/project-checkpoint-read.v1.sql') throw expected; return resource(key, name);});
  await assert.rejects(f.run(WorkspaceSource.empty(f.binding, f.operation), (s, db) => s.checkpoint(db, f.id, 'main.tex')), cause => {
    const error = native(cause, 'synthetic_resource_unavailable'); assert.equal(error.packageKey, f.key); assert.equal(error.operationId, f.operation); return true;
  }); assert.equal(expected.packageKey, f.key); assert.equal(expected.resourcePath, 'data/project-checkpoint-read.v1.sql'); await f.service.shutdown();
});

test('shutdown waits for the complete workspace source operation without holding the SQL mutex', async t => {
  const f = await fixture(t); let resume!: () => void, enter!: () => void;
  const gate = new Promise<void>(resolve => {resume = resolve;}), entered = new Promise<void>(resolve => {enter = resolve;});
  f.setDecide(async () => {enter(); await gate; return {kind: 'checkpoint', decision: {phase: 'read', record: null}};});
  const pending = f.run(WorkspaceSource.empty(f.binding, f.operation), (s, db) => s.checkpoint(db, f.id, 'main.tex')); await entered;
  let stopped = false; const closing = f.service.shutdown().then(() => {stopped = true;});
  try {await Promise.resolve(); assert.equal(stopped, false); assert.equal(f.held, 0); await f.database.withGuard(async guard => {assert.equal(guard.raw.inTransaction, false);});}
  finally {resume();} assert.equal(await pending, null); await closing; assert.equal(stopped, true);
});

test('reconciliation defers a Native index refusal once for its exact original path', async t => {
  const f = await fixture(t), source = WorkspaceSource.reconciliation(f.binding, f.operation);
  await using lifetime = source;
  const expected = NativeHostError.forProfile(NativeProfile.WritingProjects, 'synthetic_index_refusal', 'bounded refusal').package(f.key);
  t.mock.method(f.service, 'projectDecision', async () => {throw expected;});
  await source.resolve({kind: 'prepareAgentFileChanges', relativePaths: ['main.tex']});
  await assert.rejects(source.captureIndex('main.tex'), cause => {
    assert.ok(cause instanceof Flow); native(cause.failure.error, 'synthetic_index_refusal'); return true;
  });
  await source[Symbol.asyncDispose](); await f.service.shutdown();
});

test('reconciliation does not defer an unknown exception as a recoverable workspace refusal', async t => {
  const f = await fixture(t), source = WorkspaceSource.reconciliation(f.binding, f.operation), unexpected = new Error('unexpected index port exception');
  await using lifetime = source;
  t.mock.method(f.service, 'projectDecision', async () => {throw unexpected;});
  await assert.rejects(source.resolve({kind: 'prepareAgentFileChanges', relativePaths: ['main.tex']}), cause => cause === unexpected);
  await source[Symbol.asyncDispose](); await f.service.shutdown();
});

test('a deferred index refusal cannot be reused for a different file', async t => {
  const f = await fixture(t), source = WorkspaceSource.reconciliation(f.binding, f.operation);
  await using lifetime = source;
  t.mock.method(f.service, 'projectDecision', async () => {throw NativeHostError.forProfile(NativeProfile.WritingProjects, 'synthetic_index_refusal', 'bounded refusal');});
  await source.resolve({kind: 'prepareAgentFileChanges', relativePaths: ['main.tex']});
  await assert.rejects(source.captureIndex('other.tex'), cause => {
    assert.ok(cause instanceof Flow); assert.ok(cause.failure.error instanceof WorkspaceError); assert.equal(cause.failure.error.kind, 'RecoveryRequired'); return true;
  }); await source[Symbol.asyncDispose](); await f.service.shutdown();
});
