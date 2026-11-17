// Original tests/runner/unknown_outcome.rs assertions, Workbench c54f796.
import assert from 'node:assert/strict'; import {test} from 'node:test';
import {ToolExecutor, TurnRunner, RunError, type ToolOutput, type TurnEventSink} from '@research-assistant/agent-core/runner';
import {reconstructHistory, reconstructHistoryForContinuation, reconstructHistoryAfterCheckpoint, HistoryError, type ToolCall} from '@research-assistant/agent-core/model';
import {boundToolResults} from '../../../src/model/tool-output.mts';
import {AgentEvent, ConversationProjection, type EventPayload} from '@research-assistant/agent-core/protocol';
import {CatalogError, completedForkBoundary} from '@research-assistant/agent-core/conversation';
import {setup, runner, Sink, uuid, begin, call, answer, toolResponse, model, limits, errorCode} from './fixture.mts';
import {Notify} from '../compaction-hooks-fixture.mts';
class LargeOutput extends ToolExecutor {
  calls = 0n; receipts = 0n;
  constructor(readonly text: string, readonly sink: Sink | null) {super();}
  validate(): void {} async authorizeAndExecute(): Promise<ToolOutput> {this.calls++; return {content: this.text, is_error: false};}
  override async resultCommitted(): Promise<void> {
    if (this.sink !== null) assert.ok([...this.sink.projection.turn(uuid(2))?.items.values() ?? []].some(item => item.completed && item.kind.type === 'toolResult' && item.text === this.text)); this.receipts++;
  }
}
test('oversized_result_keeps_full_history_and_delivers_bounded_model_view', async () => {
  const f = setup([toolResponse(), answer()]), tools = new LargeOutput('😀abcXYZ'.repeat(30), f.sink); await runner(f, tools, {...limits(), tool_output_bytes: 64n}).run(uuid(2), f.request);
  assert.equal(tools.calls, 1n); assert.equal(tools.receipts, 1n); const feedback = f.transport.requests[1]?.messages.find(message => message.kind === 'toolResult');
  if (feedback?.kind !== 'toolResult') throw new Error('tool result'); const view = feedback.content; assert.ok(new TextEncoder().encode(view).length <= 64 && view.includes('chars truncated'));
  const history = f.sink.projection, turn = history.turn(uuid(2)); assert.ok([...turn?.items.values() ?? []].some(item => item.kind.type === 'toolResult' && item.text === tools.text)); assert.equal(history.hasUnknownToolOutcome(), false);
  const replay = reconstructHistory(history); assert.equal(boundToolResults(replay, 64n), true); assert.ok(replay.some(message => message.kind === 'toolResult' && message.content === view));
});
test('unrepresentable_model_view_preserves_known_result_and_receipt', async () => {
  const f = setup([toolResponse(), answer()]), tools = new LargeOutput('large output', null); await assert.rejects(runner(f, tools, {...limits(), tool_output_bytes: 5n}).run(uuid(2), f.request), errorCode('Budget'));
  assert.equal(tools.calls, 1n); assert.equal(tools.receipts, 1n); assert.equal(f.transport.requests.length, 1); assert.equal(f.sink.projection.hasUnknownToolOutcome(), false);
  assert.ok(reconstructHistory(f.sink.projection).some(message => message.kind === 'toolResult' && message.content === 'large output'));
});
class OwnerState {responseDone = false; readonly changed = new Notify(); readonly starts: string[] = [];}
class UnknownOwner extends ToolExecutor {
  constructor(readonly state: OwnerState) {super();} validate(): void {}
  async authorizeAndExecute(call: ToolCall): Promise<ToolOutput> {this.state.starts.push(call.callId); while (!this.state.responseDone) await this.state.changed.notified(); throw new RunError('ToolOutcomeUnknown');}
  override async resultCommitted(): Promise<void> {assert.fail('unknown effect has no acknowledged result');}
}
function event(seq: bigint, payload: EventPayload): AgentEvent {return AgentEvent.new(uuid(1), seq, 0n, uuid(4), payload);}
class Journal implements TurnEventSink {
  readonly events: AgentEvent[] = [event(1n, {type: 'turnStarted', taskKind: 'regular', turnId: uuid(2), contextSnapshotId: uuid(3), model: model()})];
  constructor(readonly sink: Sink, readonly owner: OwnerState) {}
  async emit(payload: EventPayload): Promise<void> {
    const value = event(this.sink.projection.seq() + 1n, payload); await this.sink.emit(payload); this.events.push(value);
    if (payload.type === 'modelRequestFinished') {this.owner.responseDone = true; this.owner.changed.notifyOne();}
  }
}
function assertBarrier(history: ConversationProjection, events: readonly AgentEvent[]): void {
  assert.equal(history.hasUnknownToolOutcome(), true); const unknown = (error: unknown) => error instanceof HistoryError && error.code === 'ToolOutcomeUnknown';
  assert.throws(() => reconstructHistory(history), unknown); assert.throws(() => reconstructHistoryForContinuation(history, new Map()), unknown);
  assert.throws(() => reconstructHistoryAfterCheckpoint(history, new Map(), new Map(), history.seq()), unknown); assert.throws(() => history.contextTail(history.seq()));
  const before = history.clone(); assert.throws(() => history.apply(event(history.seq() + 1n, {type: 'turnStarted', taskKind: 'regular', turnId: uuid(900), contextSnapshotId: uuid(901), model: model()}))); assert.ok(history.equals(before));
  assert.throws(() => history.apply(event(history.seq() + 1n, {type: 'conversationRolledBack', turnId: uuid(2), userTurns: 1}))); assert.ok(history.equals(before));
  assert.throws(() => completedForkBoundary(history.conversationId(), uuid(2), events), error => error instanceof CatalogError && error.code === 'Busy');
}
test('unknown_effect_holds_intents_blocks_dependent_work_and_survives_replay_and_crash', async () => {
  const f = setup([[begin(), ...call('unknown-call', '{}'), ...call('dependent-call', '{}'), {kind: 'completed', reason: 'toolCalls', endTurn: null}], answer()]);
  const state = new OwnerState(), journal = new Journal(f.sink, state), user = uuid(90);
  for (const payload of [{type: 'itemStarted', turnId: uuid(2), itemId: user, kind: {type: 'userMessage'}},
    {type: 'textDelta', turnId: uuid(2), itemId: user, text: 'question'}, {type: 'itemCompleted', turnId: uuid(2), itemId: user}] as const) await journal.emit(payload);
  await assert.rejects(new TurnRunner({...f, tools: new UnknownOwner(state), sink: journal, limits: limits()}).run(uuid(2), f.request), errorCode('ToolOutcomeUnknown'));
  assert.deepEqual(state.starts, ['unknown-call']); assert.equal(f.transport.requests.length, 1); const turn = f.sink.projection.turn(uuid(2)); assert.equal(turn?.failure?.[1], 'recovery'); assert.equal(turn?.outcome, 'failed');
  assert.equal([...turn?.items.values() ?? []].filter(item => item.accepted && item.completed && item.kind.type === 'toolCall').length, 2);
  const unknown = [...turn?.items.values() ?? []].find(item => item.kind.type === 'toolCall' && item.kind.providerCallId === 'unknown-call'); if (unknown?.kind.type !== 'toolCall') throw new Error('unknown call'); const unknownId = unknown.kind.callId;
  assert.ok(![...turn?.items.values() ?? []].some(item => item.kind.type === 'toolResult' && item.kind.callId === unknownId));
  assert.ok([...turn?.items.values() ?? []].some(item => item.completed && item.text.includes('tool_not_started') && item.kind.type === 'toolResult'));
  const replay = new ConversationProjection(uuid(1)); for (const event of journal.events) replay.apply(event); assertBarrier(replay, journal.events);
  const cutoff = journal.events.findIndex(event => event.payload().type === 'turnFailed'), prefix = journal.events.slice(0, cutoff < 0 ? undefined : cutoff), crashed = new ConversationProjection(replay.conversationId());
  for (const event of prefix) crashed.apply(event); assert.equal(crashed.hasUnknownToolOutcome(), false, 'active work is still owned until startup reconciliation');
  const interrupted = event(crashed.seq() + 1n, {type: 'turnFinished', turnId: uuid(2), outcome: 'interrupted'}); crashed.apply(interrupted); prefix.push(interrupted); assertBarrier(crashed, prefix);
});
