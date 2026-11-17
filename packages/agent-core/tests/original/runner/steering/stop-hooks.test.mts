// Original tests/runner/steering/stop_hooks.rs assertions, Workbench c54f796.
import assert from 'node:assert/strict'; import {test} from 'node:test';
import {SamplingContext, ToolExecutor, RunError, stopHookLastAssistantMessage, type StopHooks, type StopHookOutcome, type PreparedSamplingContext, type ToolOutput} from '@research-assistant/agent-core/runner';
import type {ModelRequest, ModelResponse, ToolCall} from '@research-assistant/agent-core/model';
import {setup, runner, Tools, uuid, answer, toolResponse, RetryRecorder, errorCode} from '../fixture.mts';
import {Input, user, userTexts} from './fixture.mts';
class Hook extends SamplingContext implements StopHooks {
  readonly calls: boolean[] = []; readonly responseTexts: string[] = [];
  constructor(readonly input: Input, readonly followUp: boolean) {super();}
  override stopHooks(): StopHooks {return this;}
  async prepare(_turn: string, request: ModelRequest): Promise<PreparedSamplingContext> {return {request, compacted: false};}
  async run(turnId: string, _request: ModelRequest, response: ModelResponse, active: boolean): Promise<StopHookOutcome> {
    this.responseTexts.push(stopHookLastAssistantMessage(response) ?? ''); this.calls.push(active); if (this.calls.length !== 1) return {kind: 'continue'};
    this.input.drains.push([user('arrived during hook')]); if (!this.followUp) return {kind: 'continue'};
    const itemId = uuid(900), runId = uuid(902), text = `<hook_prompt hook_run_id="${runId}">hook feedback</hook_prompt>`;
    await this.input.sink.emit({type: 'itemAccepted', turnId, itemId, kind: {type: 'hookPrompt', invocationId: uuid(901), fragments: [{runId, inputText: text}]}, text: '', phase: null, source: null});
    return {kind: 'followUp', message: user(text, itemId)};
  }
}
async function exercise(followUp: boolean): Promise<void> {
  const revised = answer(); revised[1] = {kind: 'textDelta', text: 'revised'}; const f = setup([answer(), revised]), tools = new Tools(f.sink), input = new Input(f.sink), hook = new Hook(input, followUp);
  await runner(f, tools).runWithSamplingContext(uuid(2), f.request, input, new RetryRecorder([]), hook); assert.deepEqual(hook.calls, [false, followUp]); assert.deepEqual(hook.responseTexts, ['answer', 'revised']); assert.equal(f.transport.requests.length, 2);
  const texts = userTexts(f.transport.requests[1]?.messages ?? []), steer = texts.indexOf('arrived during hook'); assert.ok(steer >= 0); if (followUp) {const feedback = texts.findIndex(text => text.includes('hook feedback')); assert.ok(feedback >= 0 && feedback < steer);}
}
test('input_arriving_during_hook_is_checked_again_before_seal', async () => {await exercise(false);});
test('hook_feedback_precedes_input_and_marks_next_hook_active', async () => {await exercise(true);});
test('pending_input_is_sampled_before_the_first_stop_hook', async () => {
  const f = setup([answer(), answer(), answer()]), tools = new Tools(f.sink), input = new Input(f.sink, [[user('already pending')]]), hook = new Hook(input, false);
  await runner(f, tools).runWithSamplingContext(uuid(2), f.request, input, new RetryRecorder([]), hook); assert.deepEqual(hook.calls, [false, false]); assert.equal(f.transport.requests.length, 3);
  const texts = userTexts(f.transport.requests[1]?.messages ?? []); assert.ok(texts.includes('already pending')); assert.ok(!texts.includes('arrived during hook'));
});
test('tool_followup_finishes_before_stop_hook_runs', async () => {
  const f = setup([toolResponse(), answer(), answer()]), tools = new Tools(f.sink), input = new Input(f.sink), hook = new Hook(input, false);
  await runner(f, tools).runWithSamplingContext(uuid(2), f.request, input, new RetryRecorder([]), hook); assert.deepEqual(hook.calls, [false, false]); assert.equal(f.transport.requests.length, 3); assert.ok(!userTexts(f.transport.requests[1]?.messages ?? []).includes('arrived during hook')); assert.equal(tools.executed, 1n);
});
class StoppingHook extends SamplingContext implements StopHooks {
  constructor(readonly input: Input) {super();} override stopHooks(): StopHooks {return this;}
  async prepare(_turn: string, request: ModelRequest): Promise<PreparedSamplingContext> {return {request, compacted: false};}
  async run(): Promise<StopHookOutcome> {this.input.drains.push([user('accepted during stop')]); return {kind: 'stop'};}
}
class StopFinalizer extends ToolExecutor {
  calls = 0n; constructor(readonly failed: boolean) {super();} validate(): void {}
  override async finalizationCall(): Promise<ToolCall | null> {return this.calls === 0n ? {namespace: null, rawArgumentsJson: null, callId: 'delivery', name: 'read', arguments: {}} : null;}
  async authorizeAndExecute(): Promise<ToolOutput> {this.calls++; return {content: 'delivery result', is_error: this.failed};}
}
test('stop_fences_pending_input_and_completes_delivery_without_resampling', async () => {
  for (const failed of [false, true]) {const f = setup([answer()]), tools = new StopFinalizer(failed), input = new Input(f.sink), operation = runner(f, tools).runWithSamplingContext(uuid(2), f.request, input, new RetryRecorder([]), new StoppingHook(input));
    if (failed) await assert.rejects(operation, errorCode('HostFinalizationFailed')); else await operation;
    assert.equal(f.transport.requests.length, 1); assert.equal(tools.calls, 1n); assert.equal(input.drains.length, 1); const turn = f.sink.projection.turn(uuid(2)); assert.equal(turn?.outcome, failed ? 'failed' : 'completed');
    assert.ok([...turn?.items.values() ?? []].some(item => item.kind.type === 'toolResult' && item.kind.isError === failed));}
});
