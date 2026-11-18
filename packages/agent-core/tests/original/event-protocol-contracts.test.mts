// All 17 original tests/event_protocol.rs tests, Workbench c54f796. Source transfer only.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {decodeJsonValue, encodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {AgentEvent, ConversationProjection, ProjectionError, decodeAgentEvent, ItemKindSerde, type EventPayload, type ItemKind} from '../../src/protocol/index.mts';
import {childSubmissionRequestId} from '../../src/conversation/identity.mts';
import {id, event, started, initial, turn, itemAt, attemptAt, testModel, eventJson, roundTripEvent, exportJson, fixtureBytes, fixtureEvents} from './event-protocol-original-fixture.mts';
import {array, object} from './contracts-original-fixture.mts';

test('hook_prompt_is_an_atomic_sourced_input_not_a_streamed_item', () => {
  const fragment = {runId: id(21), inputText: '<hook_prompt>retry</hook_prompt>'};
  const kind: ItemKind = {type: 'hookPrompt', invocationId: id(20), fragments: [fragment]};
  const accepted: EventPayload = {type: 'itemAccepted', turnId: id(2), itemId: id(10), kind, text: '', phase: null, source: null};
  const saved = event(2, accepted), decoded = roundTripEvent(saved); assert.deepEqual(decoded.toWire(), saved.toWire());
  const projection = initial(); projection.apply(decoded); assert.ok(itemAt(projection, 10).completed);
  const value = object(exportJson(projection)), firstTurn = object(array(value.turns)[0]), firstItem = object(array(firstTurn.items)[0]);
  assert.deepEqual(firstItem.kind, decodeJsonValue(ItemKindSerde.encode(kind)));
  assert.throws(() => event(2, {type: 'itemStarted', turnId: id(2), itemId: id(10), kind}));
  assert.throws(() => event(2, {...accepted, itemId: id(11), kind: {type: 'hookPrompt', invocationId: id(20), fragments: [fragment, structuredClone(fragment)]}}));
});
test('child_creation_intent_requires_the_original_accepted_call_and_survives_replay', () => {
  const projection = initial();
  const prepared: EventPayload = {type: 'childCreationPrepared', turnId: id(2), callId: id(20), version: 1, childId: id(30), operationId: id(31), submissionRequestId: null, binding: {kind: 'paper', resource_id: ' paper '}};
  assert.throws(() => projection.apply(event(2, prepared)));
  projection.apply(event(2, {type: 'itemAccepted', turnId: id(2), itemId: id(10), kind: {type: 'toolCall', callId: id(20), name: 'research_spawn_subtask', providerCallId: 'original-call', namespace: null}, text: '{}', phase: null, source: null}));
  const saved = event(3, prepared), encoded = object(eventJson(saved));
  assert.throws(() => decodeAgentEvent(encodeJsonValue({...encoded, payload: {...object(encoded.payload), version: 2}})));
  projection.apply(roundTripEvent(saved));
  const intent = turn(projection).childCreationIntents.get(id(20)); assert.ok(intent !== undefined);
  assert.equal(intent.id, id(30)); assert.equal(intent.operation_id, id(31)); assert.equal(intent.binding.resource_id, ' paper ');
  assert.equal(turn(projection).childSubmissionRequests.size, 0); assert.throws(() => projection.apply(event(4, prepared))); assert.equal(projection.seq(), 3n);
});
test('child_creation_v2_requires_and_replays_the_frozen_submission_identity', () => {
  const request = childSubmissionRequestId(id(30));
  const saved = event(3, {type: 'childCreationPrepared', turnId: id(2), callId: id(20), version: 2, childId: id(30), operationId: id(31), binding: {kind: 'paper', resource_id: 'paper'}, submissionRequestId: request});
  const value = object(eventJson(saved)); assert.equal(object(value.payload).submissionRequestId, request);
  for (const invalidRequest of [null, id(99)]) assert.throws(() => decodeAgentEvent(encodeJsonValue({...value, payload: {...object(value.payload), submissionRequestId: invalidRequest}})));
  const projection = initial(); projection.apply(event(2, {type: 'itemAccepted', turnId: id(2), itemId: id(10), kind: {type: 'toolCall', callId: id(20), name: 'research_spawn_subtask', providerCallId: 'original-call', namespace: null}, text: '{}', phase: null, source: null}));
  projection.apply(decodeAgentEvent(encodeJsonValue(value))); assert.equal(turn(projection).childSubmissionRequests.get(id(20)), request);
});
test('shared_child_creation_fixture_round_trips', () => {
  for (const fixture of ['agent-child-creation-v1.json', 'agent-child-creation-v2.json']) {
    const value = decodeJsonValue(fixtureBytes(fixture)), decoded = decodeAgentEvent(encodeJsonValue(value)); assert.deepEqual(eventJson(decoded), value);
  }
});
test('failed_model_attempt_is_durable_and_allows_a_safe_retry_attempt', () => {
  const state = new ConversationProjection(id(1)); assert.equal(state.apply(started()), 'applied');
  const payloads: EventPayload[] = [{type: 'phaseChanged', turnId: id(2), phase: 'runningModel'}, {type: 'modelRequestStarted', turnId: id(2), attemptId: id(50), model: testModel()},
    {type: 'modelRequestFailed', turnId: id(2), attemptId: id(50), error: 'temporarily unavailable', retryable: true, category: 'providerTemporaryUnavailable'},
    {type: 'modelRequestStarted', turnId: id(2), attemptId: id(51), model: testModel()}];
  for (const [index, payload] of payloads.entries()) assert.equal(state.apply(event(index + 2, payload)), 'applied');
  assert.equal(attemptAt(state, 50).outcome, 'failed');
});
test('shared_fixture_round_trips_and_replays_without_duplicate_text', () => {
  const value = decodeJsonValue(fixtureBytes('agent-events-v1.json')), events = fixtureEvents('agent-events-v1.json');
  assert.deepEqual(events.map(eventJson), value); const state = new ConversationProjection(id(1));
  for (const value of events) {assert.equal(state.apply(value), 'applied'); assert.equal(state.apply(value), 'alreadyApplied');}
  assert.equal(state.seq(), events.at(-1)?.seq()); assert.equal(state.activeTurn(), null);
  assert.equal(turn(state).outcome, 'completed'); assert.equal(itemAt(state, 13).text, '检查完成。'); assert.equal(itemAt(state, 13).nativePhase, 'finalAnswer');
  assert.deepEqual(turn(state).itemOrder, [id(10), id(11), id(12), id(13)]); assert.equal(attemptAt(state, 50).actualModel?.modelId, 'agent-test-actual'); assert.equal(attemptAt(state, 50).inputTokens, 5n);
  const failed = state.turn(id(60)); assert.ok(failed !== undefined); assert.equal(failed.outcome, 'failed'); assert.deepEqual(failed.failure, ['run budget exhausted', 'admission']);
});
test('wire_rejects_future_schema_invalid_numbers_unknown_fields_and_empty_delta', () => {
  const initial = object(eventJson(started()));
  const invalid: [string, JsonValue][] = [['schemaVersion', 2], ['seq', 0], ['seq', 9_007_199_254_740_992n], ['timestampMs', -1], ['secret', 'not an allowed field']];
  for (const [field, value] of invalid) assert.throws(() => decodeAgentEvent(encodeJsonValue({...initial, [field]: value})), field);
  assert.throws(() => AgentEvent.new(id(1), 1n, 0n, id(4), {type: 'textDelta', turnId: id(2), itemId: id(10), text: ''}));
});
test('failed_model_attempt_error_is_bounded', () => {
  for (const [error, retryable] of [['x'.repeat(1025), true], ['provider\0error', false]] as const) assert.throws(() => event(1, {type: 'modelRequestFailed', turnId: id(2), attemptId: id(50), error, retryable, category: 'provider'}));
});
test('gaps_and_bad_transitions_leave_projection_unchanged', () => {
  const state = initial(), before = state.clone();
  assert.throws(() => state.apply(event(3, {type: 'phaseChanged', turnId: id(2), phase: 'runningModel'})), cause => cause instanceof ProjectionError && cause.code === 'Gap');
  assert.throws(() => state.apply(event(2, {type: 'textDelta', turnId: id(2), itemId: id(99), text: 'late'})));
  assert.throws(() => state.apply(event(2, {type: 'phaseChanged', turnId: id(2), phase: 'runningTools'}))); assert.ok(state.equals(before));
});
test('canceled_turn_keeps_partial_text_and_rejects_late_output', () => {
  const state = new ConversationProjection(id(1));
  for (const value of [started(), event(2, {type: 'itemStarted', turnId: id(2), itemId: id(10), kind: {type: 'assistantMessage'}}), event(3, {type: 'textDelta', turnId: id(2), itemId: id(10), text: 'partial'}), event(4, {type: 'turnFinished', turnId: id(2), outcome: 'canceled'})]) state.apply(value);
  const before = state.clone(); assert.ok(itemAt(state, 10).interrupted);
  assert.throws(() => state.apply(event(5, {type: 'textDelta', turnId: id(2), itemId: id(10), text: 'late'})));
  assert.throws(() => state.apply(event(5, {type: 'turnFinished', turnId: id(2), outcome: 'completed'}))); assert.ok(state.equals(before));
});
test('assistant_text_items_keep_independent_ids_and_phases_within_one_turn', () => {
  const state = new ConversationProjection(id(1)); state.apply(started());
  const payloads: EventPayload[] = [{type: 'itemStarted', turnId: id(2), itemId: id(10), kind: {type: 'assistantMessage'}}, {type: 'textDelta', turnId: id(2), itemId: id(10), text: '进展'},
    {type: 'itemPhaseChanged', turnId: id(2), itemId: id(10), phase: 'commentary', native: false}, {type: 'itemCompleted', turnId: id(2), itemId: id(10)},
    {type: 'itemStarted', turnId: id(2), itemId: id(11), kind: {type: 'assistantMessage'}}, {type: 'textDelta', turnId: id(2), itemId: id(11), text: '结论'},
    {type: 'itemPhaseChanged', turnId: id(2), itemId: id(11), phase: 'finalAnswer', native: false}, {type: 'itemCompleted', turnId: id(2), itemId: id(11)}, {type: 'turnFinished', turnId: id(2), outcome: 'completed'}];
  for (const [index, payload] of payloads.entries()) state.apply(event(index + 2, payload));
  assert.deepEqual(turn(state).itemOrder, [id(10), id(11)]); assert.equal(itemAt(state, 10).text, '进展'); assert.equal(itemAt(state, 10).phase, 'commentary');
  assert.equal(itemAt(state, 11).text, '结论'); assert.equal(itemAt(state, 11).phase, 'finalAnswer');
});
test('orphan_tool_result_and_unfinished_success_are_rejected', () => {
  const state = initial(); assert.throws(() => state.apply(event(2, {type: 'itemStarted', turnId: id(2), itemId: id(10), kind: {type: 'toolResult', callId: id(5), isError: null}})));
  state.apply(event(2, {type: 'itemStarted', turnId: id(2), itemId: id(10), kind: {type: 'assistantMessage'}}));
  assert.throws(() => state.apply(event(3, {type: 'turnFinished', turnId: id(2), outcome: 'completed'}))); assert.equal(state.seq(), 2n);
});
test('unknown_cumulative_usage_does_not_display_a_previous_partial_total', () => {
  const state = initial(); state.apply(event(2, {type: 'usage', turnId: id(2), inputTokens: 10n, outputTokens: 5n})); state.apply(event(3, {type: 'usage', turnId: id(2), inputTokens: null, outputTokens: null}));
  assert.equal(turn(state).inputTokens, null); assert.equal(turn(state).outputTokens, null);
});
test('legacy_tool_metadata_stays_unknown_and_new_metadata_round_trips', () => {
  const legacy = {type: 'toolResult', callId: id(8)}, decoded = ItemKindSerde.decode(encodeJsonValue(legacy)); assert.ok(decoded.type === 'toolResult' && decoded.isError === null); assert.deepEqual(decodeJsonValue(ItemKindSerde.encode(decoded)), legacy);
  const failed: ItemKind = {type: 'toolResult', callId: id(8), isError: true}, json = decodeJsonValue(ItemKindSerde.encode(failed)); assert.equal(object(json).isError, true); assert.deepEqual(ItemKindSerde.decode(encodeJsonValue(json)), failed);
  const call = ItemKindSerde.decode(encodeJsonValue({type: 'toolCall', callId: id(8), name: 'read'})); assert.ok(call.type === 'toolCall' && call.providerCallId === null && call.namespace === null);
});
test('replay_rejects_reused_provider_call_identity_without_changing_state', () => {
  const projection = initial(); const call = (item: number, callId: number): EventPayload => ({type: 'itemStarted', turnId: id(2), itemId: id(item), kind: {type: 'toolCall', callId: id(callId), name: 'read', providerCallId: 'provider-call', namespace: null}});
  projection.apply(event(2, call(10, 20))); const before = projection.clone(); assert.throws(() => projection.apply(event(3, call(11, 21)))); assert.ok(projection.equals(before));
});
test('unfinished_model_attempt_is_recovered_as_interrupted_without_inventing_response', () => {
  const state = initial(); state.apply(event(2, {type: 'phaseChanged', turnId: id(2), phase: 'runningModel'})); state.apply(event(3, {type: 'modelRequestStarted', turnId: id(2), attemptId: id(80), model: structuredClone(turn(state).model)}));
  const before = state.clone(); assert.throws(() => state.apply(event(4, {type: 'turnFinished', turnId: id(2), outcome: 'completed'}))); assert.ok(state.equals(before));
  state.apply(event(4, {type: 'turnFinished', turnId: id(2), outcome: 'interrupted'})); assert.equal(attemptAt(state, 80).outcome, 'interrupted'); assert.equal(attemptAt(state, 80).actualModel, null); assert.equal(attemptAt(state, 80).inputTokens, null);
});
test('legacy_regular_and_explicit_compact_task_kinds_replay_consistently', () => {
  const legacy = object(eventJson(started())); assert.equal(Object.hasOwn(object(legacy.payload), 'taskKind'), false);
  const compact = {...legacy, payload: {...object(legacy.payload), taskKind: 'compact'}};
  for (const [wire, expected] of [[legacy, 'regular'], [compact, 'compact']] as const) {const decoded = decodeAgentEvent(encodeJsonValue(wire)); assert.deepEqual(eventJson(decoded), wire); const projection = new ConversationProjection(id(1)); projection.apply(decoded); assert.equal(turn(projection).taskKind, expected);}
});
