import {isJsonObject as isOriginalJsonObject} from '@research-assistant/workbench-backend-sdk/json-wire';
// Original tests/runner/scheduling/failure_tests.rs assertions, Workbench c54f796.
import assert from 'node:assert/strict'; import {test} from 'node:test';
import {ModelError, ModelTransport, type ModelRequest, type ModelStream, type ModelStreamEvent} from '@research-assistant/agent-core/model';
import {TurnRunner, RunError, type TurnEventSink} from '@research-assistant/agent-core/runner';
import type {EventPayload} from '@research-assistant/agent-core/protocol';
import {setup, Sink, uuid, begin, call, answer, toolResponse, limits, errorCode} from '../fixture.mts';
import {GateState, GateTools, GatedStream, GatedTransport, gateEvents} from './fixture.mts';
const canceled = (cause: unknown): boolean => cause instanceof RunError && cause.code === 'Model' && cause.modelError?.code === 'Canceled';
function noConflictingStarts(state: GateState, includeReadC: boolean): void {assert.ok(!state.trace.some(entry => entry === 'start:exclusive' || includeReadC && entry === 'start:read-c'));}
test('stream_cancellation_does_not_start_waiting_tools', {timeout: 2000}, async () => {
  class CancelStream implements ModelStream, AsyncDisposable {
    constructor(readonly inner: GatedStream) {}
    async next(): Promise<ModelStreamEvent | null> {const event = await this.inner.next(); if (event === null) throw new ModelError('Canceled'); return event;}
    [Symbol.asyncDispose](): Promise<void> {return this.inner[Symbol.asyncDispose]();}
  }
  class CancelTransport extends ModelTransport {
    events: ModelStreamEvent[] | null;
    constructor(readonly state: GateState, events: ModelStreamEvent[]) {super(); this.events = events;}
    capabilities() {return {vision: true, tools: true, parallelTools: true, reasoningEfforts: []};}
    async start(_request: ModelRequest): Promise<ModelStream> {const events = this.events; this.events = null; assert.ok(events); return new CancelStream(new GatedStream(this.state, events, false, 0));}
  }
  const f = setup([]), events = [begin(), ...call('read-a', '{"parallel":true,"pair":true}'), ...call('read-b', '{"parallel":true,"pair":true}'), ...call('exclusive', '{}')];
  const state = new GateState(); state.waitForStreamClose = true; const tools = new GateTools(state, f.sink), transport = new CancelTransport(state, events);
  await assert.rejects(new TurnRunner({...f, transport, tools, limits: limits()}).run(uuid(2), f.request), canceled);
  assert.equal(state.finished, 2n); assert.deepEqual(state.receipts, ['read-a', 'read-b']); noConflictingStarts(state, false);
  const turn = f.sink.projection.turn(uuid(2)); assert.equal(turn?.outcome, 'canceled');
  assert.ok([...turn?.items.values() ?? []].some(item => item.completed && item.text.includes('tool_not_started') && item.kind.type === 'toolResult' && item.kind.isError === true));
});
test('failed_interleaving_marker_never_starts_model_or_tools', async () => {
  class MarkerFailure implements TurnEventSink {
    constructor(readonly sink: Sink) {} async emit(payload: EventPayload): Promise<void> {if (payload.type === 'modelOutputInterleavingStarted') throw new RunError('EventSink'); await this.sink.emit(payload);}
  }
  const f = setup([toolResponse()]), state = new GateState(), tools = new GateTools(state, f.sink);
  await assert.rejects(new TurnRunner({...f, tools, sink: new MarkerFailure(f.sink), limits: limits()}).run(uuid(2), f.request), errorCode('EventSink'));
  assert.deepEqual(f.transport.requests, []); assert.deepEqual(state.trace, []);
});
test('in_stream_receipt_failure_never_starts_a_conflicting_successor', {timeout: 2000}, async () => {
  const f = setup([]), state = new GateState(); state.rejectReceipt = true; const tools = new GateTools(state, f.sink), transport = new GatedTransport(state, [gateEvents(), answer()], 2);
  await assert.rejects(new TurnRunner({...f, transport, tools, limits: limits()}).run(uuid(2), f.request), errorCode('EventSink'));
  assert.equal(state.finished, 2n); assert.deepEqual(state.receipts, []); noConflictingStarts(state, true); assert.equal(transport.requests.length, 1);
});
test('in_stream_receipt_diagnostic_keeps_persistence_barrier_and_original_detail', {timeout: 2000}, async () => {
  const f = setup([]), state = new GateState(); state.diagnosticReceipt = true; const tools = new GateTools(state, f.sink), transport = new GatedTransport(state, [gateEvents(false, null), answer()], 2);
  let observed: RunError | undefined;
  try {await new TurnRunner({...f, transport, tools, limits: limits()}).run(uuid(2), f.request); assert.fail('original receipt diagnostic must survive teardown');}
  catch (error) {if (!(error instanceof RunError)) throw error; observed = error;}
  assert.equal(observed.code, 'EventSinkDiagnostic'); const value = observed.diagnostic?.toValue(); assert.ok(isOriginalJsonObject(value));
  assert.equal(value.safeCause, 'owner_ack_failed'); assert.equal(value.callId, 'read-a'); assert.equal(state.finished, 2n); assert.deepEqual(state.receipts, []);
  noConflictingStarts(state, false); assert.equal(transport.requests.length, 1); assert.equal(f.sink.projection.turn(uuid(2))?.outcome, null, 'receipt failure cannot publish a terminal result');
});
test('in_stream_cancellation_drains_started_work_without_starting_waiting_effects', {timeout: 2000}, async () => {
  const f = setup([]), state = new GateState(); state.cancelFirst = true; const tools = new GateTools(state, f.sink), transport = new GatedTransport(state, [gateEvents(), answer()], 2);
  await assert.rejects(new TurnRunner({...f, transport, tools, limits: limits()}).run(uuid(2), f.request), canceled);
  assert.equal(state.finished, 2n); assert.deepEqual(state.receipts, ['read-b']); noConflictingStarts(state, true); assert.equal(transport.requests.length, 1);
});
test('later_parallel_cancellation_closes_stream_before_waiting_for_earlier_owner', {timeout: 2000}, async () => {
  const f = setup([]), state = new GateState(); state.cancelSecond = true; const tools = new GateTools(state, f.sink), transport = new GatedTransport(state, [gateEvents(false, null), answer()], 2);
  await assert.rejects(new TurnRunner({...f, transport, tools, limits: limits()}).run(uuid(2), f.request), canceled);
  assert.equal(state.streamClosed, true); assert.equal(state.finished, 2n); assert.deepEqual(state.receipts, ['read-a']); noConflictingStarts(state, false); assert.equal(transport.requests.length, 1);
  const turn = f.sink.projection.turn(uuid(2)); assert.equal(turn?.outcome, 'canceled');
  assert.ok([...turn?.items.values() ?? []].some(item => item.completed && item.text.includes('tool_canceled') && item.kind.type === 'toolResult' && item.kind.isError === true));
});
test('in_stream_unknown_outcome_drains_started_work_and_blocks_conflicting_successor', {timeout: 2000}, async () => {
  const f = setup([]), state = new GateState(); state.unknownSecond = true; const tools = new GateTools(state, f.sink), transport = new GatedTransport(state, [gateEvents(true, null), answer()], 2);
  await assert.rejects(new TurnRunner({...f, transport, tools, limits: limits()}).run(uuid(2), f.request), errorCode('ToolOutcomeUnknown'));
  assert.equal(state.streamClosed, true); assert.equal(state.finished, 2n); assert.deepEqual(state.receipts, ['read-a']); noConflictingStarts(state, true); assert.equal(transport.requests.length, 1);
  const unknownEnd = state.trace.indexOf('end:read-b'), otherEnd = state.trace.indexOf('end:read-a'); assert.ok(unknownEnd >= 0 && otherEnd >= 0); assert.ok(unknownEnd < otherEnd);
});
