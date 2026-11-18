// All original tests/event_protocol/output_order.rs tests at c54f796.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {type EventPayload, type ItemKind} from '../../src/protocol/index.mts';
import {id, event, initial, apply, turn, itemAt, eventJson} from './event-protocol-original-fixture.mts';
import {object} from './contracts-original-fixture.mts';
function item(state: ReturnType<typeof initial>, value: number, kind: ItemKind, complete: boolean): void {
  apply(state, {type: 'itemStarted', turnId: id(2), itemId: id(value), kind});
  if (complete) apply(state, {type: 'itemCompleted', turnId: id(2), itemId: id(value)});
}
test('ordering_fact_only_permutes_once_the_complete_output_suffix', () => {
  const state = initial(); item(state, 10, {type: 'userMessage'}, true); item(state, 11, {type: 'assistantMessage'}, true);
  item(state, 12, {type: 'toolCall', callId: id(22), name: 'read', providerCallId: 'call', namespace: null}, true);
  const order = (itemIds: string[]): EventPayload => ({type: 'modelOutputOrder', turnId: id(2), itemIds});
  assert.throws(() => state.apply(event(state.seq() + 1n, order([id(10), id(11), id(12)])))); assert.throws(() => state.apply(event(state.seq() + 1n, order([id(11)]))));
  assert.throws(() => event(state.seq() + 1n, order([id(12), id(12)])));
  apply(state, order([id(12), id(11)])); assert.deepEqual(turn(state).itemOrder, [id(10), id(12), id(11)]);
  assert.throws(() => state.apply(event(state.seq() + 1n, order([id(11), id(12)]))));
  item(state, 13, {type: 'toolResult', callId: id(22), isError: false}, true); assert.throws(() => state.apply(event(state.seq() + 1n, order([id(13)]))));
  item(state, 14, {type: 'assistantMessage'}, false); assert.throws(() => state.apply(event(state.seq() + 1n, order([id(14)]))));
});
test('native_phase_provenance_is_explicit_and_legacy_wire_remains_unchanged', () => {
  const payload = (native: boolean): EventPayload => ({type: 'itemPhaseChanged', turnId: id(2), itemId: id(10), phase: 'commentary', native});
  const legacy = object(eventJson(event(2, payload(false)))); assert.equal(Object.hasOwn(object(legacy.payload), 'native'), false);
  const native = object(eventJson(event(2, payload(true)))); assert.equal(object(native.payload).native, true);
  const state = initial(); item(state, 10, {type: 'assistantMessage'}, false); apply(state, payload(false)); assert.equal(itemAt(state, 10).nativePhase, null);
  assert.throws(() => event(state.seq() + 1n, {type: 'itemPhaseChanged', turnId: id(2), itemId: id(10), phase: 'reasoning', native: true}));
});
