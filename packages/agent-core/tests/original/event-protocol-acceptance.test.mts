// All original tests/event_protocol/acceptance.rs assertions and sequencing, c54f796.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {decodeAgentEvent, encodeAgentEvent, type EventPayload} from '../../src/protocol/index.mts';
import {decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {id, event, initial, apply, turn, itemAt, attemptAt, testModel} from './event-protocol-original-fixture.mts';
import {object, type Owned} from './contracts-original-fixture.mts';
function samplingWithOrdering(interleaved: boolean) {
  const state = initial(); apply(state, {type: 'phaseChanged', turnId: id(2), phase: 'runningModel'});
  apply(state, {type: 'modelRequestStarted', turnId: id(2), attemptId: id(50), model: testModel()});
  if (interleaved) apply(state, {type: 'modelOutputInterleavingStarted', turnId: id(2), attemptId: id(50)});
  apply(state, {type: 'modelResponseStarted', turnId: id(2), attemptId: id(50), responseId: 'r1', model: null}); return state;
}
const sampling = () => samplingWithOrdering(false);
function accepted(item: number, ordinal: number, text: string): Owned<Extract<EventPayload, {type: 'itemAccepted'}>> {
  return {type: 'itemAccepted', turnId: id(2), itemId: id(item), kind: {type: 'assistantMessage'}, text, phase: 'commentary', source: {attemptId: id(50), ordinal, providerItemId: `message-${item}`, providerDataJson: '{"version":1}'}};
}
const toolCall = (): EventPayload => ({type: 'itemAccepted', turnId: id(2), itemId: id(10), kind: {type: 'toolCall', callId: id(20), name: 'read', providerCallId: 'call', namespace: null}, text: '{}', phase: null, source: {attemptId: id(50), ordinal: 0, providerItemId: 'call-item', providerDataJson: null}});
function toolResult(state: ReturnType<typeof sampling>): void {
  apply(state, {type: 'itemStarted', turnId: id(2), itemId: id(11), kind: {type: 'toolResult', callId: id(20), isError: false}});
  apply(state, {type: 'itemCompleted', turnId: id(2), itemId: id(11)});
}

test('explicit_interleaving_preserves_legacy_order_and_positions_live_drafts', () => {
  for (const interleaved of [false, true]) {
    const state = samplingWithOrdering(interleaved); apply(state, toolCall()); toolResult(state); const cutoff = state.seq();
    apply(state, {type: 'itemStarted', turnId: id(2), itemId: id(12), kind: {type: 'assistantMessage'}});
    const expected = interleaved ? [id(10), id(12), id(11)] : [id(10), id(11), id(12)]; assert.deepEqual(turn(state).itemOrder, expected);
    apply(state, accepted(12, 1, 'later')); assert.deepEqual(turn(state).itemOrder, expected);
    apply(state, {type: 'modelRequestFinished', turnId: id(2), attemptId: id(50), inputTokens: null, outputTokens: null});
    apply(state, {type: 'turnFinished', turnId: id(2), outcome: 'completed'});
    let failed = false; try {state.contextTail(cutoff);} catch {failed = true;} assert.equal(failed, interleaved);
  }
});
test('marked_later_attempt_never_reorders_a_previous_attempt_result', () => {
  const state = samplingWithOrdering(true); apply(state, toolCall()); toolResult(state);
  apply(state, {type: 'modelRequestFinished', turnId: id(2), attemptId: id(50), inputTokens: null, outputTokens: null});
  apply(state, {type: 'modelRequestStarted', turnId: id(2), attemptId: id(51), model: testModel()});
  apply(state, {type: 'modelOutputInterleavingStarted', turnId: id(2), attemptId: id(51)});
  apply(state, {type: 'modelResponseStarted', turnId: id(2), attemptId: id(51), responseId: 'r2', model: null});
  apply(state, {type: 'itemStarted', turnId: id(2), itemId: id(12), kind: {type: 'assistantMessage'}});
  assert.deepEqual(turn(state).itemOrder, [id(10), id(11), id(12)]);
});
test('interleaving_marker_is_bound_to_a_single_unstarted_response', () => {
  const state = initial(); apply(state, {type: 'phaseChanged', turnId: id(2), phase: 'runningModel'});
  apply(state, {type: 'modelRequestStarted', turnId: id(2), attemptId: id(50), model: testModel()});
  assert.equal(attemptAt(state, 50).interleavedToolResults, false);
  const marker: EventPayload = {type: 'modelOutputInterleavingStarted', turnId: id(2), attemptId: id(50)};
  const withDraft = state.clone(); apply(withDraft, {type: 'itemStarted', turnId: id(2), itemId: id(10), kind: {type: 'assistantMessage'}});
  assert.throws(() => withDraft.apply(event(withDraft.seq() + 1n, marker)));
  const encoded = encodeAgentEvent(event(state.seq() + 1n, marker)), wire = object(decodeJsonValue(encoded));
  assert.equal(object(wire.payload).type, 'modelOutputInterleavingStarted'); assert.equal(object(wire.payload).attemptId, id(50));
  state.apply(decodeAgentEvent(encoded)); assert.equal(attemptAt(state, 50).interleavedToolResults, true);
  const before = state.clone(); assert.throws(() => state.apply(event(state.seq() + 1n, marker))); assert.ok(state.equals(before));
  const late = sampling(); assert.throws(() => late.apply(event(late.seq() + 1n, {type: 'modelOutputInterleavingStarted', turnId: id(2), attemptId: id(50)})));
});
test('accepted_item_is_complete_and_ordered_before_response_terminal', () => {
  const state = sampling(); apply(state, {type: 'itemStarted', turnId: id(2), itemId: id(10), kind: {type: 'assistantMessage'}});
  apply(state, {type: 'textDelta', turnId: id(2), itemId: id(10), text: 'A'}); apply(state, accepted(11, 0, 'B')); apply(state, accepted(10, 1, 'A'));
  assert.deepEqual(turn(state).itemOrder, [id(11), id(10)]); assert.ok(itemAt(state, 10).completed); assert.equal(itemAt(state, 10).source?.ordinal, 1); assert.equal(attemptAt(state, 50).actualModel, null);
  const before = state.clone(); assert.throws(() => state.apply(event(state.seq() + 1n, {type: 'modelOutputOrder', turnId: id(2), itemIds: [id(10), id(11)]}))); assert.ok(state.equals(before));
  apply(state, {type: 'modelRequestFailed', turnId: id(2), attemptId: id(50), error: 'connection failed', retryable: true, category: null});
  assert.ok([...turn(state).items.values()].every(item => item.completed && !item.interrupted));
});
test('invalid_acceptance_does_not_partially_complete_or_reorder_a_draft', () => {
  const state = sampling(); apply(state, {type: 'itemStarted', turnId: id(2), itemId: id(10), kind: {type: 'assistantMessage'}});
  apply(state, {type: 'textDelta', turnId: id(2), itemId: id(10), text: 'draft'});
  const legacy = accepted(10, 0, 'different'); legacy.source = null;
  for (const bad of [legacy, accepted(11, 1, 'ordinal gap')]) {const before = state.clone(); assert.throws(() => state.apply(event(state.seq() + 1n, bad))); assert.ok(state.equals(before));}
});
test('authoritative_message_corrects_current_draft_atomically_and_cannot_reopen_it', () => {
  const state = sampling(); const payloads: EventPayload[] = [{type: 'itemStarted', turnId: id(2), itemId: id(10), kind: {type: 'assistantMessage'}},
    {type: 'itemPhaseChanged', turnId: id(2), itemId: id(10), phase: 'commentary', native: true}, {type: 'textDelta', turnId: id(2), itemId: id(10), text: 'draft🙂'}];
  for (const payload of payloads) apply(state, payload);
  const corrected = accepted(10, 0, 'corrected🧪'); corrected.phase = 'finalAnswer'; const invalid = structuredClone(corrected); assert.ok(invalid.source !== null); invalid.source.ordinal = 1;
  const before = state.clone(); assert.throws(() => state.apply(event(state.seq() + 1n, invalid))); assert.ok(state.equals(before));
  apply(state, structuredClone(corrected)); const item = itemAt(state, 10); assert.equal(item.text, 'corrected🧪'); assert.equal(item.nativePhase, 'finalAnswer'); assert.equal(item.modelAttemptId, id(50)); assert.ok(item.completed && item.accepted);
  const completed = state.clone(); assert.throws(() => state.apply(event(state.seq() + 1n, corrected))); assert.ok(state.equals(completed));
});
test('a_later_attempt_cannot_adopt_an_old_assistant_draft_even_with_identical_text', () => {
  for (const failed of [false, true]) {
    const state = sampling(); apply(state, {type: 'itemStarted', turnId: id(2), itemId: id(10), kind: {type: 'assistantMessage'}}); apply(state, {type: 'textDelta', turnId: id(2), itemId: id(10), text: 'draft'});
    apply(state, failed ? {type: 'modelRequestFailed', turnId: id(2), attemptId: id(50), error: 'fixture', retryable: true, category: null} : {type: 'modelRequestFinished', turnId: id(2), attemptId: id(50), inputTokens: null, outputTokens: null});
    apply(state, {type: 'modelRequestStarted', turnId: id(2), attemptId: id(51), model: testModel()}); apply(state, {type: 'modelResponseStarted', turnId: id(2), attemptId: id(51), responseId: 'r2', model: null});
    const completion = accepted(10, 0, 'draft'); assert.ok(completion.source !== null); completion.source.attemptId = id(51);
    const before = state.clone(); assert.throws(() => state.apply(event(state.seq() + 1n, completion))); assert.ok(state.equals(before));
  }
});
test('absent_actual_model_remains_unknown_until_explicit_observation', () => {
  const state = sampling(), model = {providerId: 'test', modelId: 'observed', revision: null};
  apply(state, {type: 'modelIdentityObserved', turnId: id(2), attemptId: id(50), model: structuredClone(model)}); assert.deepEqual(attemptAt(state, 50).actualModel, model);
  const updated = {providerId: 'test', modelId: 'server-updated', revision: null}; apply(state, {type: 'modelIdentityObserved', turnId: id(2), attemptId: id(50), model: structuredClone(updated)}); assert.deepEqual(attemptAt(state, 50).actualModel, updated);
});
test('model_response_cannot_precede_request_or_overwrite_recorded_identity', () => {
  const state = initial(); state.apply(event(2, {type: 'phaseChanged', turnId: id(2), phase: 'runningModel'}));
  const model = structuredClone(turn(state).model), response: EventPayload = {type: 'modelResponseStarted', turnId: id(2), attemptId: id(80), responseId: 'response', model: structuredClone(model)};
  let before = state.clone(); assert.throws(() => state.apply(event(3, response))); assert.ok(state.equals(before));
  state.apply(event(3, {type: 'modelRequestStarted', turnId: id(2), attemptId: id(80), model})); state.apply(event(4, response));
  before = state.clone(); assert.throws(() => state.apply(event(5, response))); assert.ok(state.equals(before));
});
