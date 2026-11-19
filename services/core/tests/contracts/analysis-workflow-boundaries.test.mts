import assert from 'node:assert/strict';
import {test} from 'node:test';
import {AiError, AiCommandError} from '../../src/ai/error.mts';
import {NativeHostError} from '../../src/runtime-plugins/native/diagnostics.mts';
import {technical, identified, rejected as rejectWorkflow} from '../../src/runtime-plugins/literature-trace/service/analysis-workflow/template.mts';
import {workflowFixture, workflowReply, rejected} from './analysis-workflow-test-fixture.mts';

test('workflow technical diagnostics retain their original native identity', async t => {
  const f = await workflowFixture(t), native = f.host.error('safe_code', 'safe reason'); native.operationId = 'operation';
  const error = technical(native); assert.equal(error.kind, 'NativeWorkflow'); assert.equal(error.code(), 'native_workflow_failed');
  assert.ok(error.detail && typeof error.detail === 'object' && 'failure' in error.detail); assert.equal(error.detail.failure, native);
  assert.match(error.userMessage(), /safe_code/u); assert.match(error.userMessage(), /operation=operation/u);
  const mapped = identified('identified_code', 'safe reason', {packageKey: f.key, instanceId: 'instance', nativeRequestId: 'request'});
  assert.match(mapped.userMessage(), /identified_code/u); assert.match(mapped.userMessage(), /request=request/u);
});

test('workflow rejection conversion uses actual SDK enum tags and preserves invalid-input text', () => {
  const input = AiError.fromAnalysisWorkflow({kind: 'invalidInput', message: 'synthetic invalid input'});
  assert.equal(input.kind, 'InvalidInput'); assert.equal(input.code(), 'invalid_input'); assert.equal(input.detail, 'synthetic invalid input');
  assert.equal(AiError.fromAnalysisWorkflow({kind: 'temporaryUnavailable'}).kind, 'TemporaryUnavailable');
  const error = rejectWorkflow({kind: 'invalidInput', message: 'synthetic invalid input'}, {packageKey: 'package', instanceId: 'instance', nativeRequestId: 'request'});
  assert.equal(error.code(), 'invalid_input'); assert.match(error.userMessage(), /synthetic invalid input/u); assert.match(error.userMessage(), /request=request/u);
});

test('workflow adapters preserve unexpected values instead of manufacturing known errors', () => {
  for (const original of [undefined, null, Symbol('unwind'), new Error('unwind'), {kind: 'invalidInput'}, {kind: 'unexpected'}, {kind: 'InvalidInput', message: 'wrong wire tag'}]) {
    assert.throws(() => technical(original), cause => cause === original);
    assert.throws(() => AiError.fromAnalysisWorkflow(original), cause => cause === original);
    assert.throws(() => rejectWorkflow(original, {packageKey: 'p', instanceId: 'i', nativeRequestId: 'r'}), cause => cause === original);
  }
});

test('workflow command errors preserve immutable object details and exact integers', () => {
  const wire = {code: 'synthetic', message: 'safe', operationId: 'operation', details: {revision: 9007199254740993n, values: ['retained', null]}} as const;
  assert.deepEqual(AiCommandError.fromAnalysisWorkflow(wire).toJSON(), wire);
});

test('workflow command errors reject readonly arrays and missing canonical fields', () => {
  for (const wire of [null, ['synthetic', 'safe'] as const, {message: 'no code'}, {code: 'code', message: 7n}] as const) {
    const error = AiCommandError.fromAnalysisWorkflow(wire); assert.equal(error.code(), 'plugin_host_response_mismatch'); assert.match(error.message, /缺少规范代码或说明/u);
  }
});

for (const changed of [false, true]) test(`known workflow transport failure ${changed ? 'binds new request' : 'clears preceding request'}`, async t => {
  const f = await workflowFixture(t), original = f.host.error('plugin_host_io', 'safe transport failure');
  if (changed) f.respond(async () => {throw original;});
  else t.mock.method(f.host, 'catalogCall', async () => {throw original;});
  assert.equal(await rejected(() => f.owner.analysisWorkflowDecision(f.key, {kind: 'pageAttachment', attachment: null})), original);
  assert.equal(original.requestId, changed ? '1' : null); assert.equal(f.held(), 0);
});

test('unexpected workflow transport unwind preserves identity and does not replay', async t => {
  const f = await workflowFixture(t), original = Symbol('transport unwind'); f.respond(async () => {throw original;});
  assert.equal(await rejected(() => f.owner.analysisWorkflowDecision(f.key, {kind: 'pageAttachment', attachment: null})), original);
  assert.equal(f.calls.length, 1); const slot = f.owner.hostMutex.tryAcquire(); assert.notEqual(slot, null); slot?.release();
});

for (const mode of ['echo', 'leaf', 'cbor'] as const) test(`workflow ${mode} mismatch retains request identity and retires the host`, async t => {
  const f = await workflowFixture(t);
  f.respond(async input => {
    const reply = workflowReply(input, mode === 'leaf' ? {kind: 'status', status: 'synthetic'} : {kind: 'validated', rejection: null});
    assert.equal(reply.kind, 'analysisWorkflow'); if (reply.kind !== 'analysisWorkflow') return assert.fail();
    return {kind: 'analysisWorkflow', outcome: {...reply.outcome, ...(mode === 'echo' ? {input: {cborBase64: 'different'}} : {}), ...(mode === 'cbor' ? {decisionCborBase64: 'invalid base64'} : {})}};
  });
  const error = await rejected(() => f.owner.analysisWorkflowDecision(f.key, {kind: 'pageAttachment', attachment: null}));
  assert.ok(error instanceof NativeHostError); assert.equal(error.code, 'plugin_host_response_mismatch'); assert.equal(error.instanceId, f.instance); assert.equal(error.requestId, '1'); assert.equal(f.owner.host, null); assert.equal(f.disposed(), 2); assert.equal(f.calls.length, 1);
});
