import {isJsonObject as isOriginalJsonObject} from '@research-assistant/workbench-backend-sdk/json-wire';
// Original tests/runner/unknown_diagnostic.rs assertions, Workbench c54f796.
import assert from 'node:assert/strict'; import {test} from 'node:test';
import {ModelTransport, reconstructHistory, HistoryError, type ModelRequest, type ModelStream, type ModelStreamEvent, type ToolCall} from '@research-assistant/agent-core/model';
import {ToolExecutor, TurnRunner, RunError, ToolOutcomeDiagnostic, type TurnEventSink, type ToolOutput} from '@research-assistant/agent-core/runner';
import {AgentEvent, ConversationProjection, MAX_EVENT_NAME_CHARS, encodeAgentEvent, decodeAgentEvent, type EventPayload} from '@research-assistant/agent-core/protocol';
import {decodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {setup, Sink, uuid, begin, call, model, limits} from './fixture.mts';
import {Barrier} from '../compaction-hooks-fixture.mts';
class PendingStream implements ModelStream, AsyncDisposable {
  readonly #gate = Promise.withResolvers<void>();
  constructor(readonly events: ModelStreamEvent[]) {}
  async next(): Promise<ModelStreamEvent | null> {const event = this.events.shift(); if (event !== undefined) return event; await this.#gate.promise; return null;}
  async [Symbol.asyncDispose](): Promise<void> {this.events.length = 0; this.#gate.resolve();}
}
class PendingTransport extends ModelTransport {
  requests = 0n; #events: ModelStreamEvent[] | null;
  constructor(events: ModelStreamEvent[]) {super(); this.#events = events;}
  capabilities() {return {vision: true, tools: true, parallelTools: false, reasoningEfforts: []};}
  async start(_request: ModelRequest): Promise<ModelStream> {this.requests++; const events = this.#events; this.#events = null; if (events === null) throw new Error('one response'); return new PendingStream(events);}
}
class DiagnosticOwner extends ToolExecutor {
  readonly starts: string[] = [];
  constructor(readonly diagnostic: ToolOutcomeDiagnostic) {super();}
  validate(): void {}
  async authorizeAndExecute(call: ToolCall): Promise<ToolOutput> {this.starts.push(call.callId); throw new RunError('ToolOutcomeUnknownDiagnostic', this.diagnostic.clone());}
  override async resultCommitted(): Promise<void> {assert.fail('an unknown effect cannot have an acknowledged ToolResult');}
}
class Recording implements TurnEventSink {
  readonly events: AgentEvent[];
  constructor(readonly sink: Sink) {this.events = [AgentEvent.new(uuid(1), 1n, 0n, uuid(4), {type: 'turnStarted', taskKind: 'regular', turnId: uuid(2), contextSnapshotId: uuid(3), model: model()})];}
  async emit(payload: EventPayload): Promise<void> {const event = AgentEvent.new(uuid(1), this.sink.projection.seq() + 1n, 0n, uuid(4), payload); await this.sink.emit(payload); this.events.push(event);}
}
function object(value: JsonValue): {[key: string]: JsonValue} {if (!isOriginalJsonObject(value)) throw new Error('object'); return value;}
function errorValue(message: string) {assert.ok(message.startsWith('tool_outcome_unknown: ')); return object(decodeJsonValue(new TextEncoder().encode(message.slice('tool_outcome_unknown: '.length))));}
async function runUnknown(detail: {[key: string]: JsonValue}): Promise<string> {
  const f = setup([]), id = detail.callId; if (typeof id !== 'string') throw new Error('callId');
  const transport = new PendingTransport([begin(), ...call(id, '{}')]), tools = new DiagnosticOwner(ToolOutcomeDiagnostic.tryFromValue(detail)), journal = new Recording(f.sink);
  let error: RunError | undefined;
  try {await new TurnRunner({...f, transport, tools, sink: journal, limits: limits()}).run(uuid(2), f.request); assert.fail('unknown owner must fail');}
  catch (cause) {if (!(cause instanceof RunError)) throw cause; error = cause;}
  assert.equal(error.code, 'ToolOutcomeUnknownDiagnostic'); assert.deepEqual(error.diagnostic?.toValue(), detail); assert.equal(error.failureCategory(), 'recovery'); assert.ok(new TextEncoder().encode(error.message).length <= 1024);
  assert.equal(transport.requests, 1n); assert.deepEqual(tools.starts, [id]);
  const turn = f.sink.projection.turn(uuid(2)); assert.equal(turn?.outcome, 'failed'); assert.deepEqual(turn?.failure, [error.message, 'recovery']);
  assert.ok(![...turn?.items.values() ?? []].some(item => item.kind.type === 'toolResult')); assert.equal(f.sink.projection.hasUnknownToolOutcome(), true);
  assert.throws(() => reconstructHistory(f.sink.projection), cause => cause instanceof HistoryError && cause.code === 'ToolOutcomeUnknown');
  const replay = new ConversationProjection(uuid(1)); for (const event of journal.events.map(event => decodeAgentEvent(encodeAgentEvent(event)))) replay.apply(event);
  assert.deepEqual(replay.turn(uuid(2))?.failure, [error.message, 'recovery']); assert.throws(() => reconstructHistory(replay), cause => cause instanceof HistoryError && cause.code === 'ToolOutcomeUnknown'); return error.message;
}
test('detailed_unknown_early_exit_persists_safe_cause_without_a_tool_result_or_resampling', {timeout: 2000}, async () => {
  const detail = {code: 'TEXT_PATCH_JOURNAL_UNCONFIRMED', phase: 'target-terminal', safeCause: 'journal_sql_failed', conversationId: uuid(1), requestId: uuid(5), callId: 'original-call',
    callRequestId: `${uuid(5)}:original-call`, targetRequestId: `${uuid(5)}:original-call:file:0`, sqliteCode: 'ConstraintViolation', sqliteExtendedCode: 1811n};
  assert.deepEqual(errorValue(await runUnknown(detail)), detail);
});
test('child_archive_intent_survives_terminal_history_replay', {timeout: 2000}, async () => {
  const detail = {code: 'CHILD_CLEANUP_UNCONFIRMED', phase: 'child-cleanup', safeCause: 'child_archive_unconfirmed', conversationId: uuid(1), requestId: uuid(4), resultId: uuid(5),
    childArchiveIntentVersion: 1n, childArchiveOperationId: uuid(6), childArchiveExpectedWatermark: 2n, callId: 'child-cleanup-call'};
  assert.deepEqual(errorValue(await runUnknown(detail)), detail);
});
test('child_tracking_identity_survives_terminal_history_replay', {timeout: 2000}, async () => {
  const detail = {code: 'CHILD_TRACKING_UNCONFIRMED', phase: 'child-tracking', safeCause: 'child_cancellation_unconfirmed', conversationId: uuid(1), turnId: uuid(2), contextSnapshotId: uuid(3),
    requestId: uuid(4), childConversationId: uuid(5), childTurnId: uuid(6), childContextSnapshotId: uuid(7), callId: 'child-call'};
  assert.deepEqual(errorValue(await runUnknown(detail)), detail);
});
test('longest_safe_unknown_still_commits_a_recovery_terminal_without_resampling', {timeout: 2000}, async () => {
  const id = 'c'.repeat(MAX_EVENT_NAME_CHARS), scoped = `${uuid(5)}:${id}:file:127`;
  const detail = {code: 'C'.repeat(101), phase: 'p'.repeat(101), safeCause: 's'.repeat(101), conversationId: uuid(1), requestId: uuid(5), turnId: uuid(2), contextSnapshotId: uuid(3),
    manuscriptId: uuid(6), leaseId: uuid(7), resultId: uuid(8), callId: id, callRequestId: scoped, targetRequestId: scoped, journalRequestId: scoped, sqliteCode: 'q'.repeat(101), sqliteExtendedCode: 2147483647n};
  const summary = errorValue(await runUnknown(detail)); assert.equal(summary.identifiersOmitted, true);
  for (const [key, value] of Object.entries(detail)) if (['callId', 'targetRequestId', 'callRequestId', 'journalRequestId'].includes(key)) assert.equal(summary[key], undefined); else assert.equal(summary[key], value);
});
test('concurrent_unknown_outcomes_retain_available_recovery_diagnostic', {timeout: 2000}, async () => {
  class MixedOwner extends ToolExecutor {
    readonly barrier = new Barrier(2); constructor(readonly detail: ToolOutcomeDiagnostic) {super();}
    override supportsParallel(): boolean {return true;} validate(): void {}
    async authorizeAndExecute(call: ToolCall): Promise<ToolOutput> {await this.barrier.wait(); throw call.callId === 'generic' ? new RunError('ToolOutcomeUnknown') : new RunError('ToolOutcomeUnknownDiagnostic', this.detail.clone());}
    override async resultCommitted(): Promise<void> {assert.fail('unknown effects have no acknowledged result');}
  }
  const f = setup([]), transport = new PendingTransport([begin(), ...call('generic', '{}'), ...call('detailed', '{}')]);
  const detail = ToolOutcomeDiagnostic.tryFromValue({code: 'TEXT_PATCH_JOURNAL_UNCONFIRMED', phase: 'target-terminal', safeCause: 'journal_sql_failed', callId: 'detailed'}), tools = new MixedOwner(detail);
  let observed: RunError | undefined;
  try {await new TurnRunner({...f, transport, tools, limits: limits()}).run(uuid(2), f.request); assert.fail('detailed recovery cause must survive another unknown result');}
  catch (error) {if (!(error instanceof RunError)) throw error; observed = error;}
  assert.equal(observed.code, 'ToolOutcomeUnknownDiagnostic'); assert.deepEqual(observed.diagnostic?.toValue(), detail.toValue()); assert.equal(transport.requests, 1n);
  assert.equal(f.sink.projection.hasUnknownToolOutcome(), true); const turn = f.sink.projection.turn(uuid(2)); assert.equal(turn?.failure?.[1], 'recovery'); assert.ok(turn?.failure?.[0].includes('journal_sql_failed'));
  assert.ok(![...turn?.items.values() ?? []].some(item => item.kind.type === 'toolResult'));
});
