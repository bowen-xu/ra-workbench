import assert from 'node:assert/strict';
import {test} from 'node:test';
import {Flow, Failure, FailureCause} from '../../src/ai/structured-resource-validation/flow.mts';
import {AnalysisError} from '../../src/runtime-plugins/literature-analysis/error.mts';
import {ConversationResources} from '../../src/runtime-plugins/literature-analysis/creation-resources.mts';
import {PreparedConversation} from '../../src/runtime-plugins/literature-trace/service/analysis-workflow/overview/conversation.mts';
import {fixture as resourcesFixture} from './duplicate-read-policies-fixture.mts';

test('prepared conversation distinguishes an original policy pause, a native rejection and a foreign exception', async t => {
  const f = await resourcesFixture(t);
  const resources = await ConversationResources.load(f.catalog, {packageKey: f.key, manifest: {id: 'source_fixture'}});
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
