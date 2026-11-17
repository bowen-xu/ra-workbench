// Original tests/runner/canonical_message.rs assertions, Workbench c54f796.
import assert from 'node:assert/strict'; import {test} from 'node:test';
import type {ModelStreamEvent} from '@research-assistant/agent-core/model';
import {setup, runner, Tools, uuid, limits, begin, errorCode} from './fixture.mts';
function corrected(): ModelStreamEvent[] {return [begin(), {kind: 'assistantMessageStarted', itemId: 'm1', phase: 'commentary'},
  {kind: 'assistantTextDelta', itemId: 'm1', text: 'draft🙂'}, {kind: 'outputItemDone', item: {canonicalItemId: null, native: null,
    normalized: {type: 'message', itemId: 'm1', text: 'corrected🧪', phase: 'finalAnswer'}}}, {kind: 'completed', reason: 'stop', endTurn: null}];}
test('corrected_completion_enters_one_item_and_model_history_without_draft_concatenation', async () => {
  const f = setup([corrected()]), tools = new Tools(f.sink), result = await runner(f, tools).run(uuid(2), f.request), turn = f.sink.projection.turn(uuid(2));
  assert.equal(turn?.items.size, 1); const item = turn?.items.values().next().value;
  assert.equal(item?.text, 'corrected🧪'); assert.equal(item?.nativePhase, 'finalAnswer'); assert.ok(item?.completed && item.accepted);
  assert.equal(turn?.outcome, 'completed'); assert.equal(tools.executed, 0n); assert.equal(f.transport.requests.length, 1); assert.equal(result.responses[0]?.text, 'corrected🧪');
  const history = result.messages[1]; assert.equal(history?.kind, 'canonicalOutput'); if (history?.kind === 'canonicalOutput') {assert.equal(history.item.normalized?.type, 'message'); if (history.item.normalized?.type === 'message') assert.equal(history.item.normalized.text, 'corrected🧪');}
});
test('corrected_completion_still_counts_both_observed_draft_and_new_body_against_turn_budget', async () => {
  const f = setup([corrected()]), tools = new Tools(f.sink), bytes = BigInt(new TextEncoder().encode('draft🙂').length + new TextEncoder().encode('corrected🧪').length - 1);
  await assert.rejects(runner(f, tools, {...limits(), output_bytes: bytes}).run(uuid(2), f.request), errorCode('Budget'));
  const turn = f.sink.projection.turn(uuid(2)); assert.equal(turn?.outcome, 'failed'); assert.ok([...turn?.items.values() ?? []].every(item => !item.accepted && item.text === 'draft🙂')); assert.equal(f.transport.requests.length, 1);
});
