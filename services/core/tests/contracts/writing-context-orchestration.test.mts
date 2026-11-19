import assert from 'node:assert/strict';
import {test} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import {fixture, native} from './writing-context-orchestration-fixture.mts';
import {fixture as preparation, intent} from './context-prepare-replay-fixture.mts';
import {ContextCatalogReadError, ContextCatalogFailure} from '../../src/agent/context-catalog.mts';
import {RuntimePluginError} from '../../src/runtime-plugins/index.mts';
import {NativeHostError, NativeProfile} from '../../src/runtime-plugins/native/index.mts';
import * as repository from '../../src/agent/repository/index.mts';
import {WorkerRetention} from '../../src/agent/repository/catalog/worker-retention.mts';
import {FileIndex, IndexFailure} from '../../src/agent/writing-workspace/index.mts';
import {WorkspaceSource} from '../../src/runtime-plugins/writing-projects/context/workspace/source.mts';
import {WritingStorageError} from '../../src/agent/writing-submission.mts';
import {Error as PrepareError} from '../../src/agent/context-session/prepare-status.mts';
import {SqlImmediateFailure} from '../../src/data-interface/sql-immediate/types.mts';

test('the original repository namespace exposes the same runtime retention producer', () => {assert.equal(repository.WorkerRetention, WorkerRetention);});

test('current-file entry replays actual SQL and file capture through released Native waits', async t => {
  const f = await fixture(t), retained: WorkerRetention[] = [], spawn = WorkerRetention.prototype.spawn;
  t.mock.method(WorkerRetention.prototype, 'spawn', function<T>(this: WorkerRetention, operation: () => Promise<T> | T) {retained.push(this); return spawn.call(this, operation);});
  const result = await f.binding.readContext(f.store, f.operation, 'snapshot', (db, reader) => reader.currentFile(db, f.manuscripts, f.id, 'main.tex'));
  assert.deepEqual(result, [f.source]); assert.equal(f.held, 0); assert.equal(f.db.inTransaction, false);
  assert.equal(f.inputs.length, 6); for (const owner of new Set(retained)) assert.throws(() => owner.clone(), /retention owner closed/);
  await f.service.shutdown();
});

test('known Native decision failure reaches the canonical submission wrapper and operation identity', async t => {
  const f = await fixture(t), expected = NativeHostError.forProfile(NativeProfile.WritingProjects, 'synthetic_decision_refusal', 'bounded failure').package(f.key);
  t.mock.method(f.service, 'projectDecision', async () => {throw expected;});
  await assert.rejects(f.binding.readContext(f.store, f.operation, 'snapshot', (db, reader) => reader.currentFile(db, f.manuscripts, f.id, 'main.tex')), cause => {
    const error = native(cause, 'synthetic_decision_refusal'); assert.equal(error.operationId, f.operation); assert.equal(error, expected); return true;
  }); assert.equal(f.held, 0); await f.service.shutdown();
});

test('unexpected Native port exception keeps its identity and cannot become a typed rejection', async t => {
  const f = await fixture(t), unexpected = new Error('unexpected finite port exception');
  t.mock.method(f.service, 'projectDecision', async () => {throw unexpected;});
  await assert.rejects(f.binding.readContext(f.store, f.operation, 'snapshot', (db, reader) => reader.currentFile(db, f.manuscripts, f.id, 'main.tex')), cause => cause === unexpected);
  await f.service.shutdown();
});

test('wrong finite reply is wrapped with the original instance and request IDs', async t => {
  const f = await fixture(t); f.setDecide(async () => ({kind: 'rootKindAccepted', relativePath: 'main.tex'}));
  await assert.rejects(f.binding.readContext(f.store, f.operation, 'snapshot', (db, reader) => reader.currentFile(db, f.manuscripts, f.id, 'main.tex')), cause => {
    const error = native(cause, 'plugin_host_response_mismatch'); assert.equal(error.instanceId, 'lifecycle-instance'); assert.equal(error.requestId, 'lifecycle-request-1'); return true;
  }); await f.service.shutdown();
});

test('catalog loading creates the real diagnostic object and preserves bounded package errors', async t => {
  const f = await fixture(t); t.mock.method(f.catalog, 'package', () => {throw new RuntimePluginError('runtime_plugin_package_unknown', 'absent synthetic package');});
  await assert.rejects(f.binding.contextCatalogResources(), cause => {
    assert.ok(cause instanceof ContextCatalogReadError); assert.ok(cause.original instanceof ContextCatalogFailure);
    assert.equal(cause.original.code, 'plugin_host_package_unavailable'); assert.equal(cause.original.phase, 'admission');
    assert.equal(cause.original.packageKey, f.key); assert.match(cause.message, /packageKey=/); assert.deepEqual(cause.clone().original?.toJSON(), cause.original.toJSON()); return true;
  }); await f.service.shutdown();
});

test('catalog and text scope execute original fixed SQL and classify text paths with the original policy', async t => {
  const f = await fixture(t), catalog = await f.binding.contextCatalogResources(), scope = await f.binding.scopeResources();
  assert.deepEqual(await f.database.withGuard(g => catalog.searchManuscripts(g.raw, 'main.tex')), [[f.id, 'Original']]);
  assert.deepEqual(await f.database.withGuard(g => scope.listTextPaths(g.raw, f.id)), ['main.tex']);
  assert.equal(scope.isTextPath('main.tex'), true); assert.equal(scope.isTextPath('picture.png'), false); assert.equal(f.inputs.length, 0); await f.service.shutdown();
});

test('actual catalog SQL refusal carries safe resource and SQLite diagnostics', async t => {
  const f = await fixture(t), catalog = await f.binding.contextCatalogResources();
  f.db.authorizer({default: 'allow', deny: [{action: sqlite3.READ, table: 'manuscripts'}]});
  try {await assert.rejects(f.database.withGuard(g => catalog.searchManuscripts(g.raw, 'Original')), cause => {
    assert.ok(cause instanceof ContextCatalogReadError); assert.ok(cause.original instanceof ContextCatalogFailure); assert.equal(cause.original.resourceId, 'writing.projects.context-catalog');
    assert.equal(cause.original.sqliteExtendedCode, 23); assert.equal(cause.original.phase, 'read'); assert.match(cause.message, /sqliteExtendedCode=23/); return true;
  });} finally {f.db.authorizer(null);} await f.service.shutdown();
});

test('independent preparation returns the original preview and receipt tuple, including persisted replay', async t => {
  const f = await fixture(t), p = await preparation(t), command = intent();
  const [preview, receipt] = await f.binding.prepareIndependent(p.database, command, p.source);
  assert.equal(preview.requestId, command.request.requestId); assert.equal(receipt.replayed, false);
  const replay = await f.binding.prepareIndependent(p.database, command, p.source); assert.equal(replay[1].replayed, true);
  assert.deepEqual(replay[0], preview); assert.equal(f.inputs.length, 0); await f.service.shutdown();
});

test('a manuscript parent selects Native scope and preserves its actual admission failure in ordinary preparation', async t => {
  const f = await fixture(t), p = await preparation(t), command = intent(), resource = f.catalog.resource.bind(f.catalog);
  command.request.resources = [{kind: 'manuscript', resourceId: f.id, newMemberAccess: 'readOnly', groupAccess: 'readOnly', parts: []}];
  t.mock.method(f.catalog, 'resource', async (key: string, name: string) => name === 'data/project-file-kinds.v1.json' ? {bytes: Buffer.from('changed'), mimeType: 'text/plain'} : resource(key, name));
  await assert.rejects(f.binding.prepareIndependent(p.database, command, p.source), cause => {
    assert.ok(cause instanceof PrepareError); if(cause.kind!=='Source')t.diagnostic(JSON.stringify(cause.toWire())); assert.equal(cause.kind, 'Source'); assert.ok(cause.original && 'contextSource' in cause.original);
    assert.equal(cause.original.contextSource.requestId, command.request.requestId); return true;
  }); assert.equal((await p.sql.get('select count(*) as count from agent_submissions'))?.count, 0); await f.service.shutdown();
});

test('stopping admission becomes an ordinary preparation source diagnostic with the original package identity', async t => {
  const f = await fixture(t), p = await preparation(t); await f.service.shutdown();
  await assert.rejects(f.binding.prepareIndependent(p.database, intent(), p.source), cause => {
    assert.ok(cause instanceof PrepareError); assert.equal(cause.kind, 'Source'); return true;
  });
});

test('a failed retained worker uses the original SQL failure wrapper without losing its operation', async t => {
  const f = await fixture(t); await using retention = new WorkerRetention(); await retention[Symbol.asyncDispose]();
  await assert.rejects(f.binding.run(f.database, f.operation, retention, false, async () => 'unexpected'), cause => {
    assert.ok(cause instanceof Error && 'original' in cause); assert.ok(cause.original instanceof WritingStorageError);
    const failure = cause.original.intoInner(); assert.ok(failure instanceof SqlImmediateFailure); assert.equal(failure.kind, 'Unknown'); assert.equal(failure.diagnostic()?.operationId, f.operation); return true;
  }); await f.service.shutdown();
});

test('workspace index exposes the canonical runtime dispatcher and executes its actual registered-file check', async t => {
  const f = await fixture(t), source = WorkspaceSource.empty(f.binding, f.operation);
  await f.runSource(source, async (s, db) => {
    const index = await s.captureIndex('main.tex'); assert.ok(index instanceof FileIndex);
    await index.checkRegistered(db, f.id, 'main.tex', {sha256: f.source.revision.slice(7), byte_size: 15n, executable: false});
    await assert.rejects(index.checkUnregistered(db, f.id, 'main.tex'), cause => cause instanceof IndexFailure && cause.kind === 'Original' && cause.original === 'conflict');
  }); assert.equal(f.inputs.length, 1); await f.service.shutdown();
});

test('catalog admission failure preserves the real diagnostic object and safe package identity', async t => {
  const f = await fixture(t); await f.service.shutdown();
  await assert.rejects(f.binding.contextCatalogResources(), cause => {
    assert.ok(cause instanceof ContextCatalogReadError); assert.ok(cause.original instanceof ContextCatalogFailure);
    assert.equal(cause.original.code, 'plugin_host_stopping'); assert.equal(cause.original.phase, 'admission'); assert.equal(cause.original.packageKey, f.key); return true;
  });
});

test('catalog resource digest failure names the original grant without losing diagnostic methods', async t => {
  const f = await fixture(t), resource = f.catalog.resource.bind(f.catalog);
  t.mock.method(f.catalog, 'resource', async (key: string, name: string) => name === 'data/project-context-catalog.v1.sql' ? {bytes: Buffer.from('changed'), mimeType: 'text/plain'} : resource(key, name));
  await assert.rejects(f.binding.contextCatalogResources(), cause => {
    assert.ok(cause instanceof ContextCatalogReadError); assert.ok(cause.original instanceof ContextCatalogFailure);
    assert.equal(cause.original.resourceId, 'writing.projects.context-catalog'); assert.equal(cause.clone().original?.code, 'runtime_plugin_data_digest_mismatch'); return true;
  }); await f.service.shutdown();
});

test('catalog resource exceptions retain identity when they are not declared resource failures', async t => {
  const f = await fixture(t), unexpected = new Error('unexpected catalog resource exception'), resource = f.catalog.resource.bind(f.catalog);
  t.mock.method(f.catalog, 'resource', async (key: string, name: string) => {if (name === 'data/project-context-catalog.v1.sql') throw unexpected; return resource(key, name);});
  await assert.rejects(f.binding.contextCatalogResources(), cause => cause === unexpected); await f.service.shutdown();
});

test('ordinary preparation preserves an unknown admission exception instead of assuming a submission error', async t => {
  const f = await fixture(t), p = await preparation(t), unexpected = new Error('unexpected operation admission exception');
  t.mock.method(f.service, 'projectOperation', async () => {throw unexpected;});
  await assert.rejects(f.binding.prepareIndependent(p.database, intent(), p.source), cause => cause === unexpected); await f.service.shutdown();
});

test('terminal discovery uses the same runtime retention and real empty SQL snapshots', async t => {
  const f = await fixture(t), p = await preparation(t);
  await p.sql.run("insert into research_projects(id,title,summary,created_at) values('synthetic-writing','Synthetic','','original')");
  await p.sql.run("insert into manuscripts(id,project_id,title,root_path,created_at,updated_at) values(?1,'synthetic-writing','Synthetic','main.tex','original','original')", f.id);
  const request = {manuscriptId: f.id, after: null, limit: 10};
  assert.deepEqual((await f.binding.listPendingApplications(p.store, request)).items, []);
  assert.deepEqual((await f.binding.listPendingUndos(p.store, request)).items, []);
  assert.equal(f.inputs.length, 0); await f.service.shutdown();
});

test('ordinary preparation retains its original request while package admission is pending', async t => {
  const f = await fixture(t), p = await preparation(t), command = intent(), resource = f.catalog.resource.bind(f.catalog); let changed = false;
  t.mock.method(f.catalog, 'resource', async (key: string, name: string) => {if (!changed) {changed = true; command.request.text = 'caller mutation during admission';} return resource(key, name);});
  const [preview] = await f.binding.prepareIndependent(p.database, command, p.source);
  assert.equal(changed, true); assert.equal(preview.input.text, 'frozen'); assert.equal(command.request.text, 'caller mutation during admission'); await f.service.shutdown();
});

test('catalog operation lease survives the complete asynchronous resource load and drains before shutdown', async t => {
  const f = await fixture(t), resource = f.catalog.resource.bind(f.catalog), projectOperation = f.service.projectOperation.bind(f.service); let resume!: () => void, enter!: () => void, released = false;
  t.mock.method(f.service, 'projectOperation', async (key: string) => {
    const lease = await projectOperation(key), dispose = lease[Symbol.dispose].bind(lease);
    t.mock.method(lease, Symbol.dispose, () => {released = true; dispose();}); return lease;
  });
  const gate = new Promise<void>(resolve => {resume = resolve;}), entered = new Promise<void>(resolve => {enter = resolve;});
  t.mock.method(f.catalog, 'resource', async (key: string, name: string) => {if (name === 'data/project-context-catalog.v1.sql') {enter(); await gate;} return resource(key, name);});
  const pending = f.binding.contextCatalogResources(); await entered; let stopped = false;
  const closing = f.service.shutdown().then(() => {stopped = true;});
  try {assert.equal(released, false); assert.equal(f.held, 0);}
  finally {resume();} await pending; assert.equal(released, true); await closing; assert.equal(stopped, true); assert.equal(f.inputs.length, 0);
});
