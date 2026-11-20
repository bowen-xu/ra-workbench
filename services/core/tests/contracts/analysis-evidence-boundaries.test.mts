import {RuntimePluginError} from '../../src/runtime-plugins/index.mts';
import {HistoryResources} from '../../src/runtime-plugins/literature-analysis/resources.mts';
import {historyResourceError} from '../../src/runtime-plugins/literature-trace/service/analysis-history.mts';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {AiError} from '../../src/ai/error.mts';
import {Flow, Failure, FailureCause} from '../../src/ai/structured-resource-validation/flow.mts';
import {BoundaryFailure} from '../../src/hbs-storage/boundary.mts';
import {PluginDataError} from '../../src/data-interface/plugin-resources.mts';
import {AnalysisError} from '../../src/runtime-plugins/literature-analysis/error.mts';
import {CreationResources, ConversationResources} from '../../src/runtime-plugins/literature-analysis/creation-resources.mts';
import {PreparedConversation} from '../../src/runtime-plugins/literature-trace/service/analysis-workflow/overview/conversation.mts';
import {readSnapshot} from '../../src/runtime-plugins/literature-trace/service/analysis-workflow/docling/context.mts';
import {fixture, paper, snapshot, key} from './context-snapshot-fixture.mts';
import {fixture as resourcesFixture} from './duplicate-read-policies-fixture.mts';

test('Docling snapshot reads the original fixed SQL images in order and enforces paper ownership', async t => {
  const f = await fixture(t); await f.publish();
  await f.db.run('update paper_context_items set image_content_sha256=?1 where context_item_id in (?2,?3)', ['d'.repeat(64), 'item', 'table']);
  const sql = await readFile(new URL('../../../../tests/fixtures/native-resources-v1/literature/analysis-docling-snapshot-images.v1.sql', import.meta.url), 'utf8');
  const [captured, images] = await readSnapshot(f.db, f.owner, sql, paper, snapshot);
  assert.equal(captured.id, snapshot); assert.equal(captured.paperId, paper);
  assert.deepEqual(images, [['item', 'd'.repeat(64)], ['table', 'd'.repeat(64)]]);
  await assert.rejects(readSnapshot(f.db, f.owner, sql, 'other-paper', snapshot), cause => cause instanceof AiError && cause.kind === 'InvalidInput');
  assert.equal(f.db.inTransaction, false);
});

test('Docling original reads preserve fixed-resource failures, ordinary errors and foreign exception identity', async t => {
  const f = await fixture(t), sql = 'select ?1, ?1 where 0';
  const data = new PluginDataError('plugin_data_result_incompatible', 'synthetic mismatch', key, 'synthetic-resource', 1, 'read');
  const original = new AiError('InvalidInput', 'synthetic original');
  for (const [cause, expected] of [
    [new BoundaryFailure(new Failure(new AiError('TemporaryUnavailable'), FailureCause.SourceData(data)), 'source-read', 'notStarted'), data],
    [new BoundaryFailure(Failure.original(original), 'source-read', 'notStarted'), original],
    [Symbol.for('synthetic foreign'), Symbol.for('synthetic foreign')],
  ] as const) {
    const mock = t.mock.method(f.owner, 'loadSnapshot', async () => {throw cause;});
    try {await assert.rejects(readSnapshot(f.db, f.owner, sql, paper, snapshot), error => {
      if (expected === data) {assert.ok(error instanceof AiError); assert.equal(error.kind, 'PluginDatabase'); assert.equal(error.detail, data);}
      else assert.equal(error, expected);
      return true;
    });} finally {mock.mock.restore();}
  }
});

test('prepared conversation distinguishes an original policy pause, a native rejection and a foreign exception', async t => {
  const f = await resourcesFixture(t);
  const resources = await ConversationResources.load(f.catalog, {packageKey: f.key, manifest: {id: 'literature_library'}});
  const creation = await CreationResources.load(f.catalog, {packageKey: f.key, manifest: {id: 'literature_library'}});
  assert.deepEqual(creation.conversation(), resources.statements());
  assert.equal(f.resources.filter(name => name.startsWith('data/analysis-')).length, 12);
  const prepared = new PreparedConversation('paper', f.key, resources);
  const pause = prepared.error(Flow.need({kind: 'Changed'}));
  assert.equal(pause.code(), 'native_workflow_failed');
  assert.equal(pause.nativeWorkflowFailure().code, 'plugin_host_source_changed');
  assert.equal(pause.nativeWorkflowFailure().packageKey, f.key);
  const origin = {packageKey: f.key, instanceId: 'instance', nativeRequestId: 'request'};
  const rejected = prepared.error(Flow.fail(new Failure(new AnalysisError('InvalidInput', 'synthetic refusal'), FailureCause.NativeRejection(origin))));
  assert.equal(rejected.code(), 'invalid_input'); const native = rejected.nativeWorkflowFailure();
  assert.match(native.message, /synthetic refusal/u); assert.equal(native.requestId, 'request'); assert.equal(native.instanceId, 'instance');
  const original = new Error('synthetic SQL');
  assert.equal(prepared.error(Flow.original(AnalysisError.fromDatabase(original))).databaseError, original);
  const foreign = Symbol('foreign'); assert.throws(() => prepared.error(foreign), cause => cause === foreign);
});


test('analysis history loads original resource paths and retains exact resource diagnostics', async t => {
  const f = await resourcesFixture(t), resources = await HistoryResources.load(f.catalog, {packageKey: f.key, manifest: {id: 'literature_library'}});
  assert.equal(Object.keys(resources.statements()).length, 4);
  for (const name of ['workflow', 'latest', 'turns', 'attempts']) {
    const path = 'data/analysis-history-' + name + '.v1.sql';
    assert.ok(f.resources.includes(path));
    const failure = RuntimePluginError.new('synthetic_resource_missing', 'safe synthetic failure').package(f.key).resource(path);
    const native = historyResourceError(failure, f.key);
    assert.equal(native.code, failure.code); assert.equal(native.packageKey, f.key);
    assert.equal(native.dataError?.resourceId, 'literature.analysis-history.' + name);
    assert.equal(native.dataError?.safeCause, failure.code);
  }
  const foreign = Symbol('foreign'); assert.throws(() => historyResourceError(foreign, f.key), cause => cause === foreign);
});
