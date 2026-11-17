// Original tests/runner/sampling/end_turn.rs assertions, Workbench c54f796.
import assert from 'node:assert/strict'; import {test} from 'node:test';
import {SamplingContext, ToolExecutor, TurnInputSource, type PreparedSamplingContext, type ToolOutput} from '@research-assistant/agent-core/runner';
import type {ModelRequest, ModelMessage, ToolCall} from '@research-assistant/agent-core/model';
import {setup, runner, Tools, Sink, uuid, answer, toolResponse, RetryRecorder} from '../fixture.mts'; import {pending, hasSteer} from './fixture.mts';
class ExplicitContinuationBoundary extends SamplingContext {
  readonly followups: boolean[] = [];
  async prepare(_turn: string, request: ModelRequest, followup: boolean): Promise<PreparedSamplingContext> {this.followups.push(followup); return {request, compacted: true};}
}
test('explicit_no_tool_followup_after_compaction_precedes_pending_steer', async () => {
  const progress = answer(); progress[progress.length - 1] = {kind: 'completed', reason: 'stop', endTurn: false}; const f = setup([progress, answer(), answer()]), tools = new Tools(f.sink), input = pending(f.sink), boundary = new ExplicitContinuationBoundary();
  await runner(f, tools).runWithSamplingContext(uuid(2), f.request, input, new RetryRecorder([]), boundary); assert.equal(f.transport.requests.length, 3);
  assert.equal(hasSteer(f.transport.requests[1] ?? f.request), false); assert.equal(hasSteer(f.transport.requests[2] ?? f.request), true); assert.deepEqual(boundary.followups, [true, false]);
});
class FinalizingTools extends ToolExecutor {
  constructor(readonly inner: Tools) {super();}
  override async finalizationCall(): Promise<ToolCall | null> {return this.inner.executed === 0n ? {namespace: null, rawArgumentsJson: null, callId: 'host-finalization', name: 'read', arguments: {}} : null;}
  validate(call: ToolCall): void {this.inner.validate(call);} authorizeAndExecute(call: ToolCall): Promise<ToolOutput> {return this.inner.authorizeAndExecute(call);}
}
test('pending_steer_precedes_finalization_then_sealed_tool_followup_can_compact', async () => {
  const f = setup([answer(), answer(), answer()]), tools = new FinalizingTools(new Tools(f.sink)), input = pending(f.sink), boundary = new ExplicitContinuationBoundary();
  const result = await runner(f, tools).runWithSamplingContext(uuid(2), f.request, input, new RetryRecorder([]), boundary);
  assert.deepEqual(result.responses[0]?.toolCalls, [], 'provider facts must not gain the host-injected call'); assert.equal(result.responses[0]?.endTurn, null); assert.equal(f.transport.requests.length, 3);
  assert.equal(hasSteer(f.transport.requests[1] ?? f.request), true); assert.equal(hasSteer(f.transport.requests[2] ?? f.request), true); assert.deepEqual(boundary.followups, [false, true]); assert.equal(tools.inner.executed, 1n);
});
test('sealed_input_is_not_reopened_while_finalization_correction_continues_sampling', async () => {
  class Fence extends TurnInputSource {
    sealed = false; async hasPending(): Promise<boolean> {return false;}
    async hasPendingOrSeal(): Promise<boolean> {const was = this.sealed; this.sealed = true; assert.equal(was, false, 'inspect only once'); return false;}
    async drain(): Promise<ModelMessage[]> {assert.equal(this.sealed, false, 'sealed input cannot drain'); return [];}
  }
  class FencedFinalizer extends ToolExecutor {
    constructor(readonly tools: FinalizingTools, readonly fence: Fence) {super();}
    override finalizationCall(): Promise<ToolCall | null> {assert.equal(this.fence.sealed, true, 'seal before revoking writes'); return this.tools.finalizationCall();}
    validate(call: ToolCall): void {this.tools.validate(call);} authorizeAndExecute(call: ToolCall): Promise<ToolOutput> {return this.tools.authorizeAndExecute(call);}
  }
  const f = setup([answer(), toolResponse(), answer()]), input = new Fence(), tools = new FencedFinalizer(new FinalizingTools(new Tools(f.sink)), input);
  await runner(f, tools).runWithInput(uuid(2), f.request, input); assert.equal(f.transport.requests.length, 3); assert.equal(tools.tools.inner.executed, 2n);
});
