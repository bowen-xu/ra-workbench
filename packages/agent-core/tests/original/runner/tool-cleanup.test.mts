// Original tests/runner/tool_cleanup.rs assertions, Workbench c54f796.
import assert from 'node:assert/strict'; import {test} from 'node:test';
import {ToolExecutor, TurnRunner, RunError, type ToolOutput, type TurnEventSink} from '@research-assistant/agent-core/runner';
import {ModelError, type ModelStreamEvent, type ToolCall} from '@research-assistant/agent-core/model';
import type {EventPayload} from '@research-assistant/agent-core/protocol';
import {setup, runner, Sink, uuid, begin, call, toolResponse, answer, limits, errorCode} from './fixture.mts';
import {Notify} from '../compaction-hooks-fixture.mts';
function work(): ModelStreamEvent[] {return [begin(), ...call('running', '{}'), ...call('waiting', '{}'), {kind: 'completed', reason: 'toolCalls', endTurn: null}];}
test('oversized_result_write_failure_keeps_owner_and_blocks_waiting_tool', {timeout: 2000}, async () => {
  class LargeTools extends ToolExecutor {
    readonly starts: string[] = []; receipts = 0n; constructor(readonly release: Notify) {super();}
    validate(): void {} async authorizeAndExecute(call: ToolCall): Promise<ToolOutput> {this.starts.push(call.callId); await this.release.notified(); return {content: '🦀'.repeat(70_000), is_error: false};}
    override async resultCommitted(): Promise<void> {this.receipts++;}
  }
  class FailLarge implements TurnEventSink {
    chunks = 0n; constructor(readonly sink: Sink, readonly release: Notify) {}
    async emit(payload: EventPayload): Promise<void> {
      if (payload.type === 'textDelta' && payload.text.startsWith('🦀')) {const before = this.chunks++; if (before === 1n) throw new RunError('EventSink');}
      const finished = payload.type === 'modelRequestFinished'; await this.sink.emit(payload); if (finished) this.release.notifyOne();
    }
  }
  const f = setup([work(), answer()]), release = new Notify(), tools = new LargeTools(release), fault = new FailLarge(f.sink, release);
  await assert.rejects(new TurnRunner({...f, tools, sink: fault, limits: {...limits(), tool_output_bytes: 64n}}).run(uuid(2), f.request), errorCode('EventSink'));
  assert.deepEqual(tools.starts, ['running']); assert.equal(tools.receipts, 0n); assert.equal(f.transport.requests.length, 1); assert.equal(f.sink.projection.hasUnknownToolOutcome(), true);
  assert.ok([...f.sink.projection.turn(uuid(2))?.items.values() ?? []].some(item => item.kind.type === 'toolResult' && !item.completed && item.text === '🦀'.repeat(65_536)));
});
interface CleanupState {released: boolean; readonly changed: Notify; readonly starts: string[]; finished: bigint; receipts: bigint}
class CleanupTools extends ToolExecutor {
  constructor(readonly state: CleanupState) {super();} validate(): void {}
  async authorizeAndExecute(call: ToolCall): Promise<ToolOutput> {this.state.starts.push(call.callId); while (!this.state.released) await this.state.changed.notified(); await new Promise<void>(resolve => setImmediate(resolve)); this.state.finished++; return {content: call.callId, is_error: false};}
  override async resultCommitted(): Promise<void> {this.state.receipts++;}
}
class FailFinished implements TurnEventSink {
  constructor(readonly sink: Sink, readonly state: CleanupState) {}
  async emit(payload: EventPayload): Promise<void> {
    if (payload.type === 'modelRequestFinished') {this.state.released = true; this.state.changed.notifyOne(); throw new RunError('EventSink');} await this.sink.emit(payload);
  }
}
test('persistence_failure_drains_running_owner_without_starting_waiting_effects_or_acknowledging', {timeout: 2000}, async () => {
  const f = setup([work()]), state: CleanupState = {released: false, changed: new Notify(), starts: [], finished: 0n, receipts: 0n}, tools = new CleanupTools(state);
  await assert.rejects(new TurnRunner({...f, tools, sink: new FailFinished(f.sink, state), limits: limits()}).run(uuid(2), f.request), errorCode('EventSink'));
  assert.deepEqual(state.starts, ['running']); assert.equal(state.finished, 1n, "await the running owner's teardown"); assert.equal(state.receipts, 0n, 'no durable result, no receipt');
  assert.equal([...f.sink.projection.turn(uuid(2))?.items.values() ?? []].filter(item => item.kind.type === 'toolCall' && item.completed).length, 2, 'waiting intent remains a recovery barrier'); assert.equal(f.transport.requests.length, 1);
});
test('explicit_owner_cancellation_is_paired_but_never_receipted_or_resampled', async () => {
  class CanceledTools extends ToolExecutor {
    executions = 0n; validate(): void {}
    async authorizeAndExecute(): Promise<ToolOutput> {this.executions++; await new Promise<void>(resolve => setImmediate(resolve)); throw RunError.fromModel(new ModelError('Canceled'));}
    override async resultCommitted(): Promise<void> {assert.fail('a canceled owner reported no retained result');}
  }
  const output = toolResponse(); output.splice(output.length - 1, 0, ...call('not-started-after-cancel', '{}')); output.splice(1, 0, {kind: 'usage', usage: {inputTokens: 10n, outputTokens: 3n}});
  const f = setup([output, answer()]), tools = new CanceledTools();
  await assert.rejects(runner(f, tools).run(uuid(2), f.request), error => error instanceof RunError && error.code === 'Model' && error.modelError?.code === 'Canceled');
  assert.equal(f.transport.requests.length, 1); const turn = f.sink.projection.turn(uuid(2)); assert.equal(turn?.outcome, 'canceled'); assert.equal(tools.executions, 1n);
  assert.equal(f.sink.projection.hasUnknownToolOutcome(), false, 'known unstarted calls are durably paired');
  assert.ok([...turn?.items.values() ?? []].some(item => item.completed && item.text.includes('tool_not_started')));
  assert.deepEqual([turn?.inputTokens, turn?.outputTokens], [10n, 3n], 'a later tool cancellation must retain known completed-response usage');
  assert.ok([...turn?.items.values() ?? []].some(item => item.completed && item.text.includes('tool_canceled') && item.kind.type === 'toolResult' && item.kind.isError === true));
});
test('failed_tool_result_stays_failed_in_durable_projection_and_model_history', async () => {
  class FailedTools extends ToolExecutor {receipts = 0n; validate(): void {} async authorizeAndExecute(): Promise<ToolOutput> {return {content: 'file missing', is_error: true};} override async resultCommitted(): Promise<void> {this.receipts++;}}
  const f = setup([toolResponse(), answer()]), tools = new FailedTools(); await runner(f, tools).run(uuid(2), f.request); assert.equal(tools.receipts, 1n, 'actual error results still own a receipt');
  const result = f.transport.requests[1]?.messages[2]; assert.equal(result?.kind, 'toolResult'); if (result?.kind === 'toolResult') assert.equal(result.isError, true);
  assert.ok([...f.sink.projection.turn(uuid(2))?.items.values() ?? []].some(item => item.kind.type === 'toolResult' && item.kind.isError === true));
});
test('execution_rejection_becomes_a_tool_result_for_model_continuation', async () => {
  class RejectedExecution extends ToolExecutor {validate(): void {} async authorizeAndExecute(): Promise<ToolOutput> {throw new RunError('ToolRejected');} override async resultCommitted(): Promise<void> {assert.fail('synthetic execution rejection owns no executor receipt');}}
  const f = setup([toolResponse(), answer()]); await runner(f, new RejectedExecution()).run(uuid(2), f.request);
  const result = f.transport.requests[1]?.messages[2]; assert.equal(result?.kind, 'toolResult'); if (result?.kind === 'toolResult') {assert.equal(result.isError, true); assert.ok(result.content.includes('"code":"tool_rejected"'));}
  assert.ok([...f.sink.projection.turn(uuid(2))?.items.values() ?? []].some(item => item.kind.type === 'toolResult' && item.kind.isError === true));
});
