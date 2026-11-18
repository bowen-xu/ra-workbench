// All original tests/event_protocol/compaction.rs tests at c54f796, source-only.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {decodeAgentEvent} from '../../src/protocol/index.mts';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {id, event, initial, turn, itemAt, attemptAt, testModel, eventJson, exportJson} from './event-protocol-original-fixture.mts';
import {array, object} from './contracts-original-fixture.mts';
test('standalone_compaction_completion_is_distinct_from_stream_completion', () => {
  const state = initial(); state.apply(event(2, {type: 'phaseChanged', turnId: id(2), phase: 'runningModel'}));
  state.apply(event(3, {type: 'modelRequestStarted', turnId: id(2), attemptId: id(50), model: testModel()}));
  assert.throws(() => state.apply(event(4, {type: 'modelRequestFinished', turnId: id(2), attemptId: id(50), inputTokens: 9n, outputTokens: 2n})));
  state.apply(event(4, {type: 'modelCompactionFinished', turnId: id(2), attemptId: id(50), inputTokens: 9n, outputTokens: 2n}));
  assert.equal(attemptAt(state, 50).responseId, null); assert.equal(attemptAt(state, 50).outcome, 'completed'); assert.equal(attemptAt(state, 50).inputTokens, 9n);
});
test('context_compaction_lifecycle_has_no_model_attempt_or_text', () => {
  const state = initial(), start = event(2, {type: 'itemStarted', turnId: id(2), itemId: id(60), kind: {type: 'contextCompaction'}}), wire = object(eventJson(start));
  assert.equal(object(object(wire.payload).kind).type, 'contextCompaction'); state.apply(decodeAgentEvent(encodeJsonValue(wire)));
  assert.throws(() => state.apply(event(3, {type: 'textDelta', turnId: id(2), itemId: id(60), text: 'not a summary'})));
  assert.throws(() => state.apply(event(3, {type: 'turnFinished', turnId: id(2), outcome: 'completed'})));
  state.apply(event(3, {type: 'itemCompleted', turnId: id(2), itemId: id(60)})); state.apply(event(4, {type: 'turnFinished', turnId: id(2), outcome: 'completed'}));
  assert.equal(turn(state).attempts.size, 0); assert.equal(turn(state).inputTokens, null); assert.equal(turn(state).outputTokens, null); assert.ok(itemAt(state, 60).completed);
  const exported = object(exportJson(state)), firstTurn = object(array(exported.turns)[0]), firstItem = object(array(firstTurn.items)[0]); assert.equal(object(firstItem.kind).type, 'contextCompaction');
});
test('unfinished_context_compaction_is_interrupted_when_turn_cancels', () => {
  const state = initial(); state.apply(event(2, {type: 'itemStarted', turnId: id(2), itemId: id(60), kind: {type: 'contextCompaction'}})); state.apply(event(3, {type: 'turnFinished', turnId: id(2), outcome: 'canceled'}));
  assert.equal(itemAt(state, 60).completed, false); assert.ok(itemAt(state, 60).interrupted);
  assert.throws(() => state.apply(event(4, {type: 'itemCompleted', turnId: id(2), itemId: id(60)})));
});
