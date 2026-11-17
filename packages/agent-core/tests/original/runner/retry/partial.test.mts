// Original tests/runner/retry/partial.rs assertions, Workbench c54f796.
import assert from 'node:assert/strict'; import {test} from 'node:test';
import {ModelError, reconstructHistory, type ModelMessage, type ModelRequest, type ModelStreamEvent} from '@research-assistant/agent-core/model';
import {TurnRunner, RunError, SamplingContext, type PreparedSamplingContext} from '@research-assistant/agent-core/runner';
import {setup, Tools, uuid, begin, call, answer, toolResponse, limits, NoAdditionalInputForTest, RetryRecorder} from '../fixture.mts';
import {script, response, failure, type Step} from './fixture.mts';
function partial(error: ModelError | null): Step {const events: (ModelStreamEvent | ModelError)[] = [begin(), {kind: 'textDelta', text: 'failed draft'}, ...call('not-executable', '{}').slice(0, 2)]; if (error !== null) events.push(error); return {kind: 'stream', events};}
function hasDraft(messages: readonly ModelMessage[]): boolean {return messages.some(message => ((message.kind === 'user' && message.sourceItemId === null) || message.kind === 'assistant') && message.content.some(part => part.kind === 'text' && part.text.includes('failed draft')));}
const failed = (code: ModelError['code']) => (error: unknown): boolean => error instanceof RunError && error.code === 'Model' && error.modelError?.code === code;
test('streamed_failure_and_eof_retry_from_completed_tool_history_without_draft_or_reexecution', async () => {
  for (const error of [new ModelError('Unavailable'), new ModelError('ServerOverloaded'), null]) {
    const f = setup([]), transport = script([response(toolResponse()), partial(error), response(answer())]), tools = new Tools(f.sink), waits: bigint[] = [];
    const result = await new TurnRunner({...f, transport, tools, limits: limits()}).runWithRetryWait(uuid(2), f.request, new NoAdditionalInputForTest(), new RetryRecorder(waits));
    assert.equal(tools.executed, 1n); assert.equal(result.responses.length, 2); assert.deepEqual(waits, [250n]); assert.equal(transport.requests.length, 3);
    assert.deepEqual(transport.requests[1]?.messages, transport.requests[2]?.messages); assert.ok(transport.requests[2]?.messages.some(message => message.kind === 'toolResult')); assert.equal(hasDraft(transport.requests[2]?.messages ?? []), false);
    const turn = f.sink.projection.turn(uuid(2)); assert.equal(turn?.outcome, 'completed'); const draft = [...turn?.items.values() ?? []].find(item => item.text === 'failed draft'); assert.ok(draft?.interrupted && !draft.completed);
    assert.ok([...turn?.items.values() ?? []].some(item => item.text === 'answer' && item.completed)); const restored = reconstructHistory(f.sink.projection); assert.equal(hasDraft(restored), false); assert.ok(restored.some(message => message.kind === 'toolResult'));
  }
});
test('partial_failure_exhaustion_keeps_original_error_and_no_synthetic_continuation', async () => {
  for (const modelCalls of [1, 8]) {
    const f = setup([]), original = structuredClone(f.request.messages), transport = script(Array.from({length: modelCalls}, () => partial(new ModelError('Unavailable')))), tools = new Tools(f.sink), waits: bigint[] = [];
    await assert.rejects(new TurnRunner({...f, transport, tools, limits: {...limits(), model_calls: BigInt(modelCalls)}}).runWithRetryWait(uuid(2), f.request, new NoAdditionalInputForTest(), new RetryRecorder(waits)), failed('Unavailable'));
    assert.equal(transport.requests.length, modelCalls); assert.ok(waits.every(delay => delay === 250n)); assert.ok(transport.requests.every(request => {assert.deepEqual(request.messages, original); return true;})); assert.equal(tools.executed, 0n); assert.equal(f.sink.projection.turn(uuid(2))?.outcome, 'failed');
  }
});
test('completed_call_before_stream_failure_is_paired_before_retry_without_reexecution', async () => {
  for (const code of ['Unavailable', 'Canceled'] as const) {
    const f = setup([]), transport = script([{kind: 'stream', events: [begin(), ...call('accepted-before-failure', '{}'), new ModelError(code)]}, response(answer())]), tools = new Tools(f.sink);
    const operation = new TurnRunner({...f, transport, tools, limits: limits()}).run(uuid(2), f.request);
    if (code === 'Canceled') {await assert.rejects(operation, failed('Canceled')); assert.equal(transport.requests.length, 1);} else {await operation; assert.equal(transport.requests.length, 2); assert.ok(transport.requests[1]?.messages.some(message => message.kind === 'toolResult' && message.callId === 'accepted-before-failure'));}
    assert.equal(tools.executed, 1n); assert.ok([...f.sink.projection.turn(uuid(2))?.items.values() ?? []].some(item => item.kind.type === 'toolResult' && item.completed));
  }
});
test('committed_tool_before_stream_retry_prepares_its_requested_context_window_first', async () => {
  class Rollover extends SamplingContext {
    requested = false; prepared = 0n;
    override async observeToolResult(_turn: string, request: ModelRequest): Promise<void> {assert.ok(request.messages.some(message => message.kind === 'toolResult')); this.requested = true;}
    async prepare(_turn: string, request: ModelRequest, followup: boolean): Promise<PreparedSamplingContext> {
      assert.equal(followup, true); const requested = this.requested; this.requested = false; assert.equal(requested, true); this.prepared++;
      return {request: {...request, messages: [{kind: 'user', content: [{kind: 'text', text: 'replacement window'}], sourceItemId: null}]}, compacted: true};
    }
  }
  const f = setup([]), transport = script([{kind: 'stream', events: [begin(), ...call('request-rollover', '{}'), new ModelError('Unavailable')]}, response(answer())]), tools = new Tools(f.sink), context = new Rollover();
  await new TurnRunner({...f, transport, tools, limits: limits()}).runWithSamplingContext(uuid(2), f.request, new NoAdditionalInputForTest(), new RetryRecorder([]), context);
  assert.equal(tools.executed, 1n); assert.equal(context.prepared, 1n); assert.equal(transport.requests.length, 2); assert.deepEqual(transport.requests[1]?.messages, [{kind: 'user', content: [{kind: 'text', text: 'replacement window'}], sourceItemId: null}]);
});
test('received_text_resets_backoff_before_the_response_finishes', async () => {
  const f = setup([]), transport = script([failure(new ModelError('Unavailable'), false), failure(new ModelError('Unavailable'), true), partial(new ModelError('Unavailable')), response(answer())]), tools = new Tools(f.sink), waits: bigint[] = [];
  await new TurnRunner({...f, transport, tools, limits: {...limits(), model_calls: 4n}}).runWithRetryWait(uuid(2), f.request, new NoAdditionalInputForTest(), new RetryRecorder(waits)); assert.deepEqual(waits, [250n, 500n, 250n]);
});
test('exhaustion_does_not_erase_previously_completed_tool_history_on_reopen', async () => {
  const f = setup([]), transport = script([response(toolResponse()), partial(new ModelError('Unavailable')), partial(new ModelError('Unavailable')), partial(new ModelError('Unavailable'))]), tools = new Tools(f.sink);
  await assert.rejects(new TurnRunner({...f, transport, tools, limits: limits()}).runWithRetryWait(uuid(2), f.request, new NoAdditionalInputForTest(), new RetryRecorder([])), failed('Unavailable'));
  const restored = reconstructHistory(f.sink.projection); assert.equal(hasDraft(restored), false); assert.ok(restored.some(message => message.kind === 'toolResult')); assert.equal(tools.executed, 1n);
});
