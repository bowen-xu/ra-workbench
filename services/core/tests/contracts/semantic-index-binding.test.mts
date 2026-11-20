import assert from 'node:assert/strict';
import {test, type TestContext} from 'node:test';
import {cp} from 'node:fs/promises';
import {join} from 'node:path';
import type {IndexInputV1, IndexDecisionV1} from '@research-assistant/workbench-backend-sdk/semantic-index/rules';
import {IndexInputV1Serde, IndexDecisionV1Serde} from '@research-assistant/workbench-backend-sdk/semantic-index/rules';
import {CancellationSignal} from '../../src/ai/provider/cancellation.mts';
import {Cache, IndexRun} from '../../src/runtime-plugins/literature-index/decisions.mts';
import {IndexResources} from '../../src/runtime-plugins/literature-index/resources.mts';
import {Error as IndexError} from '../../src/runtime-plugins/literature-index/failure.mts';
import {getStatus, queueRetry, loadJob, markRunning, markReady} from '../../src/runtime-plugins/literature-index/repository.mts';
import {reconcile} from '../../src/runtime-plugins/literature-index/reconciler.mts';
import {literatureFixture} from '../original/runtime-plugins/native/package-original-fixture.mts';
import {migratedConnection} from '../original/notes/document-save-fixture.mts';
import {ReconciliationHost} from '../original/runtime-plugins/general-lifecycle-original/index-host-fixture.mts';
import {AppStore} from '../../src/storage/app-store.mts';
import {LiteratureTraceService} from '../../src/runtime-plugins/literature-trace/service.mts';
import {run as execute} from '../../src/runtime-plugins/literature-index/execute.mts';
import {SemanticIndexError} from '../../src/ai/knowledge-contracts.mts';
import {SemanticIndexManager} from '../../src/runtime-plugins/literature-index/manager.mts';
import {cancelSemanticIndexJob} from '../../src/runtime-plugins/literature-index/commands.mts';

async function fixture(t: TestContext) {
  const {root, catalog} = await literatureFixture(t, Buffer.from('synthetic host, never executed'));
  await cp(new URL('../../../../tests/fixtures/native-resources-v1/literature/', import.meta.url), join(root.path, 'writing/data'), {recursive: true});
  const listing = await catalog.discover(), selected = listing.packages[0]; assert.ok(selected !== undefined);
  const resources = await IndexResources.load(catalog, selected), db = await migratedConnection(t);
  db.configure('integerMode', 'bigint');
  await db.exec(`insert into embedding_spaces(id,provider_id,region,model_id,model_revision,dimension,scalar_type,distance_metric,normalization,document_input_role,query_input_role,instruction_set_version,created_at)
    values('space','qwen-embedding','region','model','revision',1,'float32','cosine','l2','document','query','v1','synthetic');
    insert into embedding_index_generations(id,namespace,embedding_space_id,backend_kind,generation,status,relative_database_path,lance_table,index_kind,config_json,created_at,activated_at)
    values('generation','accepted_concepts','space','lancedb',1,'active','synthetic','accepted_concepts','exact','{}','synthetic','synthetic');
    insert into semantic_representations(id,subject_kind,subject_id,subject_revision,representation_kind,namespace,render_version,rendered_text,input_sha256,created_at)
    values('representation','concept','concept',1,'concept_identity','accepted_concepts','v1','synthetic','${'a'.repeat(64)}','synthetic');
    insert into embedding_records(id,representation_id,embedding_space_id,index_generation_id,lance_table,lance_row_id,vector_encoding,status,created_at,updated_at)
    values('record','representation','space','generation','accepted_concepts','row','float32','queued','synthetic','synthetic');
    insert into embedding_outbox_jobs(id,embedding_record_id,attempt,status,idempotency_key,created_at)
    values('job','record',1,'queued','synthetic-job','synthetic');`);
  return {db, resources, catalog, key: selected.packageKey, root: root.path};
}

function observe(cache: Cache, need: IndexError, decision: IndexDecisionV1): IndexInputV1 {
  assert.equal(need.kind, 'Need');
  const input = need.need.input;
  assert.deepEqual(IndexInputV1Serde.decode(IndexInputV1Serde.encode(input)), input);
  const reply = IndexDecisionV1Serde.decode(IndexDecisionV1Serde.encode(decision));
  cache.values.push({need: need.need, decision: reply, origin: {packageKey: 'synthetic-package', instanceId: 'synthetic-instance', nativeRequestId: 'synthetic-request'}});
  return input;
}

async function needs(operation: () => Promise<unknown>): Promise<IndexError> {
  try {await operation();} catch (cause) {assert.ok(cause instanceof IndexError); assert.equal(cause.kind, 'Need'); return cause;}
  assert.fail('original rule observation expected');
}

test('status uses original non-optional columns and rejects changed SQL-prefix observations', async t => {
  const {db, resources} = await fixture(t), cache = new Cache();
  const need = await needs(() => getStatus(new IndexRun(resources, cache), db));
  const input = observe(cache, need, {kind: 'flag', value: false});
  assert.equal(input.stage, 'status');
  if (input.stage !== 'status') assert.fail('status input expected');
  assert.deepEqual(input.spaces.map(space => [space.modelRevision, space.generation, space.generationStatus]), [['revision', 1n, 'active']]);
  const result = await getStatus(new IndexRun(resources, cache), db);
  assert.equal(result.reconciliationRequired, false); assert.deepEqual(result.runningJobIds, []);
  await db.run('update embedding_records set status=?1 where id=?2', ['failed', 'record']);
  await assert.rejects(getStatus(new IndexRun(resources, cache), db), cause => cause instanceof IndexError && cause.kind === 'Conflict');
});

test('retry reuses the original SDK job decision after confirmed rollback', async t => {
  const {db, resources} = await fixture(t), cache = new Cache();
  const need = await needs(() => queueRetry(new IndexRun(resources, cache), db, 'representation'));
  assert.equal(db.inTransaction, false);
  const input = need.need.input; assert.equal(input.stage, 'retry');
  if (input.stage !== 'retry' || input.latest === null) assert.fail('original existing job expected');
  assert.equal(input.record_status, 'queued');
  observe(cache, need, {kind: 'reuseJob', summary: input.latest, should_start: true});
  const [summary, start] = await queueRetry(new IndexRun(resources, cache), db, 'representation');
  assert.equal(summary.jobId, 'job'); assert.equal(start, true); assert.equal(db.inTransaction, false);
  assert.equal((await db.get('select count(*) as count from embedding_outbox_jobs'))?.count, 1n);
});

test('running and ready writes retain Deferred rollback and exact original decision slots', async t => {
  const {db, resources} = await fixture(t), running = new Cache();
  const first = await needs(() => markRunning(new IndexRun(resources, running), db, 'job', 'lease'));
  assert.deepEqual(first.need.input, {stage: 'running', changed: 1n});
  assert.equal(db.inTransaction, false); assert.equal((await db.get('select status from embedding_outbox_jobs'))?.status, 'queued');
  observe(running, first, {kind: 'validated'}); await markRunning(new IndexRun(resources, running), db, 'job', 'lease');
  const job = await loadJob(new IndexRun(resources, new Cache()), db, 'job'); assert.ok(job !== undefined);
  const ready = new Cache();
  const writeNeed = await needs(() => markReady(new IndexRun(resources, ready), db, job, 17n, 1));
  assert.deepEqual(writeNeed.need.input, {stage: 'ready', changed: 1n}); observe(ready, writeNeed, {kind: 'validated'});
  const activation = await needs(() => markReady(new IndexRun(resources, ready), db, job, 17n, 1));
  assert.equal(activation.need.input.stage, 'activate'); assert.equal(db.inTransaction, false);
  observe(ready, activation, {kind: 'flag', value: false}); await markReady(new IndexRun(resources, ready), db, job, 17n, 1);
  assert.deepEqual(await db.get('select status,lance_dataset_version,vector_norm from embedding_records'), {status: 'ready', lance_dataset_version: 17n, vector_norm: 1});
  assert.equal((await db.get('select status from embedding_outbox_jobs'))?.status, 'succeeded'); assert.equal(db.inTransaction, false);
});

test('reconciliation executes original missing, replace and orphan actions with original counts', async () => {
  const records = ['keep', 'replace', 'missing'].map(id => ({recordId: id, representationId: id, lanceRowId: id, inputSha256: 'expected', status: 'ready'}));
  const metadata = ['keep', 'replace', 'orphan'].map(id => ({row_id: id, input_sha256: 'expected', dataset_version: 17n, vector_norm: 1}));
  const host = new ReconciliationHost([{namespace: 'accepted_concepts', relativeDatabasePath: 'synthetic', dimension: 1n, records}], metadata, input => {
    assert.equal(input.stage, 'reconcileRecord'); if (input.stage !== 'reconcileRecord') assert.fail('original record input');
    return {kind: 'reconcile', action: input.record.recordId === 'keep' ? {kind: 'keep'} : input.record.recordId === 'replace' ? {kind: 'replace'} : {kind: 'missing', count_repaired: true}};
  });
  const summary = await reconcile(host, 'run', new CancellationSignal());
  assert.deepEqual([summary.checkedCount, summary.missingCount, summary.orphanCount, summary.repairedCount], [3n, 2n, 1n, 3n]);
  assert.deepEqual(host.deleted, ['replace', 'orphan']); assert.deepEqual(host.repaired.map(record => record.recordId), ['replace', 'missing']);
  assert.equal(host.finalized[0]?.status, 'succeeded');
});

test('production execution releases the actual connection before its finite rule wait', async t => {
  const f = await fixture(t), store = await AppStore.forTest(f.db, join(f.root, 'objects')), owner = new LiteratureTraceService(f.catalog);
  let calls = 0;
  t.mock.method(owner, 'semanticIndexRule', async (key: string, input: IndexInputV1) => {
    calls++; assert.equal(key, f.key); assert.equal(input.stage, 'status');
    const guard = await store.connection();
    try {assert.equal(guard.raw.inTransaction, false);} finally {await guard.close();}
    assert.deepEqual(IndexInputV1Serde.decode(IndexInputV1Serde.encode(input)), input);
    return [{kind: 'flag', value: false}, {packageKey: key, instanceId: 'synthetic-instance', nativeRequestId: 'synthetic-request'}] as const;
  });
  const output = await execute(owner, store, f.key, f.resources, {kind: 'Status'});
  assert.equal(calls, 1); assert.equal(output.kind, 'Status');
  if (output.kind !== 'Status') assert.fail('original status result');
  assert.equal(output.value.spaces[0]?.modelRevision, 'revision'); assert.equal(output.value.reconciliationRequired, false);
});

test('cancel command retains owned semantic diagnostics and foreign error identity', async t => {
  const manager = new SemanticIndexManager();
  const mock = t.mock.method(manager, 'cancel', async () => {throw new SemanticIndexError('Canceled');});
  await assert.rejects(cancelSemanticIndexJob(manager, 'job'), value => {
    assert.deepEqual(value, {code: 'canceled', message: '语义索引任务已取消'}); return true;
  });
  const foreign = {marker: 'synthetic foreign failure'};
  mock.mock.mockImplementation(async () => {throw foreign;});
  await assert.rejects(cancelSemanticIndexJob(manager, 'job'), value => value === foreign);
});
