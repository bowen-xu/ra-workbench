// Original tests/runner/sampling.rs assertions, Workbench c54f796.
import assert from 'node:assert/strict'; import {test} from 'node:test';
import {ModelError, ModelTransport, type ModelRequest, type ModelStream} from '@research-assistant/agent-core/model';
import {TurnRunner, RunError} from '@research-assistant/agent-core/runner';
import {setup, runner, Tools, uuid, answer, toolResponse, limits, RetryRecorder, type Transport} from './fixture.mts';
import {Input, user, userTexts} from './steering/fixture.mts'; import {Boundary, pending, hasSteer, type Mutation} from './sampling/fixture.mts';
const failed = (code: ModelError['code']) => (error: unknown): boolean => error instanceof RunError && error.code === 'Model' && error.modelError?.code === code;
test('compaction_without_old_followup_allows_new_input_before_sampling', async () => {
  const f = setup([answer(), answer()]), tools = new Tools(f.sink), input = pending(f.sink), boundary = new Boundary(); input.drains.push([user('arrived during compact')]); boundary.compactWithoutFollowup = true;
  await runner(f, tools).runWithSamplingContext(uuid(2), f.request, input, new RetryRecorder([]), boundary);
  assert.equal(f.transport.requests.length, 2); const next = f.transport.requests[1]; if (next === undefined) throw new Error('request'); assert.equal(hasSteer(next), true); assert.ok(userTexts(next.messages).includes('arrived during compact'));
  assert.deepEqual(boundary.followups, [false]); assert.equal(tools.executed, 0n);
});
test('installed_mid_turn_window_resumes_tool_result_before_consuming_pending_steer', async () => {
  const f = setup([toolResponse(), answer(), answer()]), tools = new Tools(f.sink), input = pending(f.sink), boundary = new Boundary();
  await runner(f, tools).runWithSamplingContext(uuid(2), f.request, input, new RetryRecorder([]), boundary); assert.equal(f.transport.requests.length, 3);
  assert.equal(hasSteer(f.transport.requests[1] ?? f.request), false); assert.equal(hasSteer(f.transport.requests[2] ?? f.request), true); assert.equal(tools.executed, 1n); assert.deepEqual(boundary.followups, [true, false]); assert.deepEqual(input.closing, [true, false, true]); assert.equal(f.sink.projection.turn(uuid(2))?.outcome, 'completed');
});
test('safe_retry_does_not_recompact_or_unlock_steer_before_the_old_followup', async () => {
  class RetryAfterTool extends ModelTransport {starts = 0n; constructor(readonly inner: Transport) {super();} capabilities() {return this.inner.capabilities();} start(request: ModelRequest): Promise<ModelStream> {const index = this.starts++; if (index === 1n) this.inner.failures = 1n; return this.inner.start(request);}}
  const f = setup([toolResponse(), answer(), answer()]), tools = new Tools(f.sink), input = pending(f.sink), boundary = new Boundary(), waits: bigint[] = [];
  await new TurnRunner({...f, transport: new RetryAfterTool(f.transport), tools, limits: {...limits(), model_calls: 4n}}).runWithSamplingContext(uuid(2), f.request, input, new RetryRecorder(waits), boundary);
  assert.equal(f.transport.requests.length, 4); assert.equal(hasSteer(f.transport.requests[1] ?? f.request), false); assert.equal(hasSteer(f.transport.requests[2] ?? f.request), false); assert.equal(hasSteer(f.transport.requests[3] ?? f.request), true);
  assert.deepEqual(boundary.followups, [true, false]); assert.equal(tools.executed, 1n); assert.equal(waits.length, 1);
});
test('failed_or_canceled_compaction_preserves_pending_input_and_durable_tool_result', async () => {
  for (const code of ['Unavailable', 'Canceled'] as const) {const f = setup([toolResponse()]), tools = new Tools(f.sink), input = pending(f.sink), boundary = new Boundary(); boundary.fail = new ModelError(code);
    await assert.rejects(runner(f, tools).runWithSamplingContext(uuid(2), f.request, input, new RetryRecorder([]), boundary), failed(code));
    assert.equal(f.transport.requests.length, 1); assert.equal(tools.executed, 1n); assert.deepEqual(input.closing, []); assert.equal(input.drains.length, 1); const turn = f.sink.projection.turn(uuid(2));
    assert.ok([...turn?.items.values() ?? []].some(item => item.kind.type === 'toolResult' && item.completed)); assert.equal(turn?.outcome, code === 'Canceled' ? 'canceled' : 'failed');}
});
test('context_adapter_cannot_change_frozen_model_tools_or_execution_policy', async () => {
  for (const mutation of ['model', 'tools', 'namespace', 'outputLimit', 'parallel', 'reasoning'] satisfies Mutation[]) {
    const f = setup([toolResponse()]), tools = new Tools(f.sink), input = pending(f.sink), boundary = new Boundary(); boundary.mutation = mutation;
    const request = mutation === 'namespace' ? {...f.request, tools: f.request.tools.map((tool, index) => index === 0 ? {...tool, namespace: 'original'} : tool)} : f.request;
    await assert.rejects(runner(f, tools).runWithSamplingContext(uuid(2), request, input, new RetryRecorder([]), boundary), failed('InvalidRequest'));
    assert.equal(f.transport.requests.length, 1); assert.deepEqual(input.closing, []); assert.equal(tools.executed, 1n); assert.ok([...f.sink.projection.turn(uuid(2))?.items.values() ?? []].some(item => item.kind.type === 'toolResult' && item.completed));
  }
});
test('final_answer_without_pending_input_does_not_compact', async () => {
  const f = setup([answer()]), tools = new Tools(f.sink), input = new Input(f.sink), boundary = new Boundary(); await runner(f, tools).runWithSamplingContext(uuid(2), f.request, input, new RetryRecorder([]), boundary); assert.deepEqual(boundary.followups, []);
});
test('failed_steer_only_compaction_does_not_consume_or_commit_pending_input', async () => {
  for (const code of ['Canceled', 'InvalidRequest'] as const) {const f = setup([answer()]), tools = new Tools(f.sink), input = pending(f.sink), context = new Boundary(); context.fail = new ModelError(code);
    await assert.rejects(runner(f, tools).runWithSamplingContext(uuid(2), f.request, input, new RetryRecorder([]), context), failed(code)); assert.equal(input.drains.length, 1); assert.deepEqual(input.closing, [true]); assert.equal(f.transport.requests.length, 1);
    assert.ok(![...f.sink.projection.turn(uuid(2))?.items.values() ?? []].some(item => item.kind.type === 'userMessage')); assert.equal(tools.executed, 0n);}
});
