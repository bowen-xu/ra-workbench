// Original tests/runner/reasoning_summary.rs assertions, Workbench c54f796.
import assert from 'node:assert/strict'; import {test} from 'node:test';
import type {ModelStreamEvent} from '@research-assistant/agent-core/model';
import {ReasoningSummaryIndex} from '@research-assistant/agent-core/protocol';
import {RunError} from '@research-assistant/agent-core/runner';
import {setup, runner, Tools, uuid, limits, begin, answer} from './fixture.mts';
export function summary(id: string, text: string): ModelStreamEvent {return {kind: 'outputItemDone', item: {canonicalItemId: null, native: null,
  normalized: {type: 'reasoningSummary', itemId: id, text, parts: [{index: ReasoningSummaryIndex.from(0n), startByte: 0n, lenByte: BigInt(new TextEncoder().encode(text).length)}]}}};}
test('public_summary_is_canonical_context_and_process_history_without_a_final_answer_fallback', async () => {
  const f = setup([[begin(), {kind: 'reasoningSummaryStarted', itemId: 'rs'}, {kind: 'reasoningSummaryDelta', itemId: 'rs', summaryIndex: ReasoningSummaryIndex.from(-(1n << 63n)), text: 'draft你'},
    summary('rs', 'corrected🙂'), {kind: 'completed', reason: 'stop', endTurn: false}], answer()]), tools = new Tools(f.sink);
  const result = await runner(f, tools).run(uuid(2), f.request); assert.equal(result.responses[0]?.text, '');
  assert.ok(f.transport.requests[1]?.messages.some(message => message.kind === 'canonicalOutput' && message.item.normalized?.type === 'reasoningSummary' && message.item.normalized.text === 'corrected🙂'));
  const turn = f.sink.projection.turn(uuid(2)); assert.equal([...turn?.items.values() ?? []].filter(item => item.kind.type === 'reasoningSummary').length, 1);
  assert.ok([...turn?.items.values() ?? []].filter(item => item.kind.type === 'assistantMessage').every(item => item.text === 'answer'));
  const reason = [...turn?.items.values() ?? []].find(item => item.kind.type === 'reasoningSummary');
  assert.ok(reason?.completed && reason.reasoningDraft === null); assert.equal(tools.executed, 0n);
});
test('sparse_completed_summary_keeps_its_closed_identity_when_start_and_delta_arrive_late', async () => {
  for (const lateDelta of [false, true]) {
    const output: ModelStreamEvent[] = [begin(), summary('rs', 'done'), {kind: 'reasoningSummaryStarted', itemId: 'rs'}];
    if (lateDelta) output.push({kind: 'reasoningSummaryDelta', itemId: 'rs', summaryIndex: ReasoningSummaryIndex.from(0n), text: 'late ignored'});
    output.push({kind: 'completed', reason: 'stop', endTurn: null});
    const f = setup([output]), tools = new Tools(f.sink); await runner(f, tools, {...limits(), output_bytes: 4n}).run(uuid(2), f.request);
    const turn = f.sink.projection.turn(uuid(2)); assert.equal(turn?.outcome, 'completed');
    const reasons = [...turn?.items.values() ?? []].filter(item => item.kind.type === 'reasoningSummary');
    assert.equal(reasons.length, 1); assert.ok(reasons[0]?.completed && reasons[0].reasoningDraft === null); assert.equal(reasons[0]?.text, 'done'); assert.equal(tools.executed, 0n);
  }
});
test('cross_kind_duplicate_provider_identity_is_a_model_failure_after_preserving_the_first_fact', async () => {
  for (const summaryFirst of [true, false]) {
    const reason = summary('same', 'first'), message: ModelStreamEvent = {kind: 'outputItemDone', item: {canonicalItemId: null, native: null,
      normalized: {type: 'message', itemId: 'same', text: 'first', phase: null}}};
    const f = setup([[begin(), ...(summaryFirst ? [reason, message] : [message, reason]), {kind: 'completed', reason: 'stop', endTurn: null}]]), tools = new Tools(f.sink);
    await assert.rejects(runner(f, tools).run(uuid(2), f.request), error => error instanceof RunError && error.code === 'Model' && error.modelError?.code === 'InvalidStream');
    const turn = f.sink.projection.turn(uuid(2)); assert.equal(turn?.failure?.[1], 'provider');
    const accepted = [...turn?.items.values() ?? []].filter(item => item.accepted); assert.equal(accepted.length, 1); assert.equal(accepted[0]?.completed, true); assert.equal(accepted[0]?.text, 'first'); assert.equal(tools.executed, 0n);
  }
});
