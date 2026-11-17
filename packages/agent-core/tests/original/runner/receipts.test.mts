// Original tests/runner/receipts.rs assertions, Workbench c54f796.
import assert from 'node:assert/strict'; import {test} from 'node:test';
import {ToolExecutor, TurnRunner, RunError, type TurnEventSink, type ToolOutput} from '@research-assistant/agent-core/runner';
import type {EventPayload} from '@research-assistant/agent-core/protocol'; import type {ToolCall} from '@research-assistant/agent-core/model';
import {setup, runner, Sink, uuid, answer, toolResponse, limits, errorCode} from './fixture.mts';
class ReceiptTools extends ToolExecutor {
  executions = 0n; receipts = 0n;
  constructor(readonly sink: Sink, readonly failReceipt: boolean) {super();}
  validate(): void {} async authorizeAndExecute(): Promise<ToolOutput> {this.executions++; return {content: 'retained result', is_error: false};}
  override async resultCommitted(call: ToolCall): Promise<void> {
    assert.equal(call.callId, 'call-1'); assert.equal(this.sink.projection.hasUnknownToolOutcome(), true);
    assert.ok([...this.sink.projection.turn(uuid(2))?.items.values() ?? []].some(item => item.kind.type === 'toolResult' && item.completed));
    this.receipts++; if (this.failReceipt) throw new RunError('ToolRejected');
  }
}
class ResultFailure implements TurnEventSink {
  constructor(readonly sink: Sink) {}
  async emit(payload: EventPayload): Promise<void> {
    if (payload.type === 'itemCompleted' && this.sink.projection.turn(uuid(2))?.items.get(payload.itemId)?.kind.type === 'toolResult') throw new RunError('EventSink'); await this.sink.emit(payload);
  }
}
class ConfirmationFailure implements TurnEventSink {
  constructor(readonly sink: Sink) {} async emit(payload: EventPayload): Promise<void> {if (payload.type === 'toolReceiptConfirmed') throw new RunError('EventSink'); await this.sink.emit(payload);}
}
class NoReceiptTools extends ToolExecutor {
  validate(): void {} override requiresResultReceipt(): boolean {return false;}
  async authorizeAndExecute(): Promise<ToolOutput> {return {content: 'read-only result', is_error: false};}
  override async resultCommitted(): Promise<void> {assert.fail('a receipt-free owner must not receive an acknowledgement');}
}
class NextRequestFailure implements TurnEventSink {
  constructor(readonly sink: Sink) {} async emit(payload: EventPayload): Promise<void> {
    if (payload.type === 'modelRequestStarted' && [...this.sink.projection.turn(uuid(2))?.items.values() ?? []].some(item => item.completed && item.kind.type === 'toolResult')) throw new RunError('EventSink'); await this.sink.emit(payload);
  }
}
test('receipt_runs_only_after_durable_result_and_before_model_continuation', async () => {
  for (const failReceipt of [false, true]) {
    const f = setup([toolResponse(), answer()]), tools = new ReceiptTools(f.sink, failReceipt), operation = runner(f, tools).run(uuid(2), f.request);
    if (failReceipt) {await assert.rejects(operation, errorCode('EventSink')); assert.equal(f.transport.requests.length, 1); assert.equal(f.sink.projection.hasUnknownToolOutcome(), true);}
    else {await operation; assert.equal(f.transport.requests.length, 2); assert.equal(f.sink.projection.hasUnknownToolOutcome(), false);}
    assert.equal(tools.executions, 1n); assert.equal(tools.receipts, 1n);
  }
});
test('failed_result_commit_retains_resources_and_never_reexecutes_tool', async () => {
  const f = setup([toolResponse(), answer()]), tools = new ReceiptTools(f.sink, false);
  await assert.rejects(new TurnRunner({...f, tools, sink: new ResultFailure(f.sink), limits: limits()}).run(uuid(2), f.request), errorCode('EventSink'));
  assert.equal(tools.executions, 1n); assert.equal(tools.receipts, 0n); assert.equal(f.transport.requests.length, 1); assert.equal(f.sink.projection.hasUnknownToolOutcome(), true);
});
test('explicitly_receipt_free_tool_needs_no_confirmation_event_or_owner_callback', async () => {
  const f = setup([toolResponse(), answer()]); await new TurnRunner({...f, tools: new NoReceiptTools(), sink: new ConfirmationFailure(f.sink), limits: limits()}).run(uuid(2), f.request);
  assert.equal(f.transport.requests.length, 2); assert.equal(f.sink.projection.hasUnknownToolOutcome(), false);
});
test('receipt_free_result_survives_interruption_without_a_spurious_recovery_barrier', async () => {
  const f = setup([toolResponse(), answer()]); await assert.rejects(new TurnRunner({...f, tools: new NoReceiptTools(), sink: new NextRequestFailure(f.sink), limits: limits()}).run(uuid(2), f.request), errorCode('EventSink'));
  await f.sink.emit({type: 'turnFinished', turnId: uuid(2), outcome: 'interrupted'}); assert.equal(f.sink.projection.hasUnknownToolOutcome(), false);
  assert.ok([...f.sink.projection.turn(uuid(2))?.items.values() ?? []].some(item => item.completed && item.kind.type === 'toolResult'));
});
test('failed_confirmation_record_keeps_barrier_after_owner_acknowledged', async () => {
  const f = setup([toolResponse(), answer()]), tools = new ReceiptTools(f.sink, false);
  await assert.rejects(new TurnRunner({...f, tools, sink: new ConfirmationFailure(f.sink), limits: limits()}).run(uuid(2), f.request), errorCode('EventSink'));
  assert.equal(tools.executions, 1n); assert.equal(tools.receipts, 1n); assert.equal(f.transport.requests.length, 1); assert.equal(f.sink.projection.hasUnknownToolOutcome(), true);
});
