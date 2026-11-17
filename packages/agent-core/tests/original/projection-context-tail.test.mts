// Original protocol/projection_context_tail.rs tests, Workbench c54f796. No migration gate is claimed yet.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ConversationProjection} from '../../src/protocol/index.mts';
import {reconstructHistoryAfterCheckpoint} from '../../src/model/history.mts';
import {emit, item, nextId, start} from './projection-fixture.mts';

test('checkpoint_tail_omits_covered_context_and_input_but_keeps_later_reply', () => {
  const history = new ConversationProjection(nextId()), turn = nextId(); start(history, turn);
  item(history, turn, nextId(), {type: 'userMessage'}, 'old user'); const cutoff = history.seq();
  item(history, turn, nextId(), {type: 'assistantMessage'}, 'later reply');
  emit(history, {type: 'turnFinished', turnId: turn, outcome: 'completed'});
  const original = history.clone();
  const contexts = new Map([[turn, [{kind: 'text' as const, text: 'covered context'}]]]);
  const messages = reconstructHistoryAfterCheckpoint(history, contexts, new Map(), cutoff);
  assert.equal(messages.length, 1); const message = messages[0];
  assert.ok(message?.kind === 'canonicalOutput' && message.item.canonicalItemId !== null
    && message.item.normalized?.type === 'message' && message.item.normalized.text === 'later reply');
  assert.ok(history.equals(original));
});

test('rejects_a_cutoff_inside_a_streaming_item_or_tool_pair', () => {
  const history = new ConversationProjection(nextId()), turn = nextId(); start(history, turn); const call = nextId();
  item(history, turn, nextId(), {type: 'toolCall', callId: call, name: 'read', providerCallId: null, namespace: null}, '{}');
  const cutoff = history.seq();
  item(history, turn, nextId(), {type: 'toolResult', callId: call, isError: false}, 'evidence');
  emit(history, {type: 'turnFinished', turnId: turn, outcome: 'completed'});
  assert.throws(() => history.contextTail(cutoff)); assert.throws(() => history.contextTail(2n));
  assert.doesNotThrow(() => history.contextTail(0n));
});

test('output_order_is_part_of_each_items_checkpoint_boundary', () => {
  const history = new ConversationProjection(nextId()), turn = nextId(); start(history, turn);
  item(history, turn, nextId(), {type: 'userMessage'}, 'input'); const beforeOutput = history.seq();
  const first = nextId(), second = nextId(), toolItem = nextId(), call = nextId();
  item(history, turn, first, {type: 'assistantMessage'}, 'before tool');
  item(history, turn, second, {type: 'assistantMessage'}, 'after tool');
  item(history, turn, toolItem, {type: 'toolCall', callId: call, name: 'read', providerCallId: 'provider-call', namespace: null}, '{}');
  const completedBeforeOrder = history.seq();
  emit(history, {type: 'modelOutputOrder', turnId: turn, itemIds: [first, toolItem, second]});
  const orderedBeforeResult = history.seq(), result = nextId();
  item(history, turn, result, {type: 'toolResult', callId: call, isError: false}, 'result'); const paired = history.seq();
  const later = nextId(); item(history, turn, later, {type: 'assistantMessage'}, 'later response');
  emit(history, {type: 'turnFinished', turnId: turn, outcome: 'completed'});
  assert.throws(() => history.contextTail(completedBeforeOrder), 'completed items still depend on the later ordering fact');
  assert.throws(() => history.contextTail(orderedBeforeResult), 'a result cannot outlive its removed call');
  assert.deepEqual(history.contextTail(paired).turn(turn)?.itemOrder, [later]);
  assert.deepEqual(history.contextTail(beforeOutput).turn(turn)?.itemOrder, [first, toolItem, second, result, later]);
});
