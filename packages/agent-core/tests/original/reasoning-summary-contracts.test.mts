// All ten original tests/reasoning_summary.rs tests at c54f796, including shared golden replay.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {ResponseAssembler} from '../../src/model/stream.mts';
import {ModelError, validateModelRequest, type ModelMessage, type ModelStreamEvent, type CompletedModelItem} from '../../src/model/types.mts';
import {validateCompletedModelItem} from '../../src/model/completed.mts';
import {reconstructHistory} from '../../src/model/history.mts';
import {ConversationProjection, ReasoningSummaryIndex, type EventPayload, ProjectionError} from '../../src/protocol/index.mts';
import {restoreMessages, storeMessages} from '../../src/context/checkpoint.mts';
import {Utf8JsonTokenEstimator} from '../../src/context/accounting.mts';
import {ConversationExport, ConversationExportSerde} from '../../src/conversation/export.mts';
import {id, event, apply, itemAt, fixtureBytes, fixtureEvents} from './event-protocol-original-fixture.mts';

const model = () => ({providerId: 'fixture', modelId: 'reasoning', revision: null});
function assembler(textBytes: bigint): ResponseAssembler {const value = new ResponseAssembler({textBytes, argumentBytes: 1024n, toolCalls: 8n}); value.push({kind: 'started', responseId: 'response', actualModel: model()}); return value;}
function delta(itemId: string, index: bigint, text: string): ModelStreamEvent {return {kind: 'reasoningSummaryDelta', itemId, summaryIndex: ReasoningSummaryIndex.from(index), text};}
function summary(itemId: string, text: string, startByte = 0n, lenByte = BigInt(Buffer.byteLength(text))): CompletedModelItem {
  return {canonicalItemId: null, native: null, normalized: {type: 'reasoningSummary', itemId, text, parts: [{index: ReasoningSummaryIndex.from(0n), startByte, lenByte}]}};
}
function done(itemId: string, text: string): Extract<ModelStreamEvent, {kind: 'outputItemDone'}> {return {kind: 'outputItemDone', item: summary(itemId, text)};}
const end = (): ModelStreamEvent => ({kind: 'completed', reason: 'stop', endTurn: null});
const code = (expected: ModelError['code']) => (cause: unknown): boolean => cause instanceof ModelError && cause.code === expected;
const invalidTransition = (cause: unknown): boolean => cause instanceof ProjectionError && cause.code === 'InvalidTransition';
function validateRequest(messages: readonly ModelMessage[]): void {
  validateModelRequest({requestId: id(1), model: model(), messages, tools: [], maxOutputTokens: 1, parallelToolCalls: false, reasoningEffort: null, capturedHistory: null},
    {vision: false, tools: false, parallelTools: false, reasoningEfforts: []});
}

test('summary_completion_replaces_its_draft_and_never_becomes_assistant_final_text', () => {
  const stream = assembler(1024n); stream.push({kind: 'reasoningSummaryStarted', itemId: 'rs'});
  for (const value of [delta('rs', -(1n << 63n), 'A1'), delta('rs', (1n << 63n) - 1n, 'B你'), delta('rs', -(1n << 63n), 'A2')]) stream.push(value);
  const value = done('rs', 'corrected🙂'); stream.push(value);
  const completed = stream.completedItem(value); assert.ok(completed?.normalized?.type === 'reasoningSummary' && completed.normalized.text === 'corrected🙂');
  stream.push(delta('rs', 0n, 'late ignored')); stream.push(end()); const response = stream.finish();
  assert.ok(response.text === '' && response.toolCalls.length === 0);
  assert.ok(response.output.length === 1 && response.output[0]?.type === 'reasoningSummary' && response.output[0].text === 'corrected🙂');
});
test('sparse_summaries_orphan_progress_and_an_empty_summary_keep_independent_identities', () => {
  const stream = assembler(1024n); stream.push(delta('orphan', (1n << 63n) - 1n, 'ignored'));
  stream.push(done('one', 'first')); stream.push(done('empty', '')); stream.push(done('two', 'second')); stream.push(end());
  const response = stream.finish(); assert.equal(response.output.length, 3); assert.equal(response.text, '');
});
test('public_summary_text_uses_existing_response_capacity_and_utf8_ranges_are_validated', () => {
  let stream = assembler(16n); stream.push({kind: 'reasoningSummaryStarted', itemId: 'rs'});
  assert.throws(() => stream.push(delta('rs', (1n << 63n) - 1n, 'x'.repeat(17))), code('BudgetExceeded'));
  stream = assembler(16n); assert.throws(() => stream.push(done('rs', 'x'.repeat(17))), code('BudgetExceeded'));
  for (const value of [summary('rs', '🙂', 1n, 3n), summary('rs', '🙂', 0n, 3n), summary('rs', '🙂', 0n, (1n << 64n) - 1n)]) assert.throws(() => validateCompletedModelItem(value), code('InvalidStream'));
  assert.doesNotThrow(() => validateCompletedModelItem(summary('rs', '🙂', 0n, 4n)));
});
test('public_summary_facts_survive_checkpoint_and_accounting_without_native_body_duplication', () => {
  const messages: ModelMessage[] = [{kind: 'canonicalOutput', item: done('rs', 'summary你').item}];
  const stored = storeMessages(messages); assert.deepEqual(restoreMessages(stored, () => null), messages);
  const estimate = new Utf8JsonTokenEstimator().estimate(messages, []); assert.ok(estimate !== null && estimate > 0n); validateRequest(messages);
});
test('shared_golden_replays_grouped_drafts_replaces_completion_and_exports_unfinished_parts', () => {
  const events = fixtureEvents('agent-reasoning-summary-v1.json'), projection = new ConversationProjection(id(1));
  for (const value of events) {
    projection.apply(value);
    if (value.seq() === 9n) {const draft = itemAt(projection, 20); assert.equal(draft.text, 'A1你A2B🦀'); assert.ok(draft.reasoningDraft !== null); assert.equal([...draft.reasoningDraft.parts()].length, 2);}
  }
  assert.equal(itemAt(projection, 20).text, '完成你🙂'); assert.equal(itemAt(projection, 20).reasoningDraft, null); assert.ok(itemAt(projection, 21).interrupted);
  const restored = reconstructHistory(projection); assert.equal(restored.length, 3);
  assert.ok(restored.every(message => message.kind === 'canonicalOutput' && message.item.normalized?.type === 'reasoningSummary'));
  const exported = ConversationExport.fromProjection({id: id(1), title: 'Synthetic reasoning facts', internal: false, archived: false, durable_count: BigInt(events.length), created_at: '2026-10-26T00:00:00.000Z', updated_at: '2026-10-26T00:00:00.000Z'}, projection);
  assert.deepEqual(decodeJsonValue(ConversationExportSerde.encode(exported)), decodeJsonValue(fixtureBytes('agent-reasoning-summary-export-v1.json')));
});
test('generic_text_and_completion_cannot_bypass_summary_parts_or_canonical_acceptance', () => {
  const events = fixtureEvents('agent-reasoning-summary-v1.json'), projection = new ConversationProjection(id(1));
  for (const value of events.slice(0, 5)) projection.apply(value);
  for (const payload of [{type: 'textDelta', turnId: id(2), itemId: id(20), text: 'bypass'}, {type: 'itemCompleted', turnId: id(2), itemId: id(20)}] satisfies EventPayload[]) {
    const before = projection.clone(); assert.throws(() => projection.apply(event(6, payload)), invalidTransition); assert.ok(projection.equals(before));
  }
});
test('summary_drafts_require_a_model_attempt_and_cannot_receive_another_attempts_progress_or_source', () => {
  const events = fixtureEvents('agent-reasoning-summary-v1.json'), projection = new ConversationProjection(id(1));
  const first = events[0]; assert.ok(first !== undefined); projection.apply(first);
  assert.throws(() => projection.apply(event(2, {type: 'itemStarted', turnId: id(2), itemId: id(20), kind: {type: 'reasoningSummary', parts: []}})), invalidTransition);
  for (const value of events.slice(1, 5)) projection.apply(value);
  apply(projection, {type: 'modelRequestFinished', turnId: id(2), attemptId: id(10), inputTokens: null, outputTokens: null});
  apply(projection, {type: 'modelRequestStarted', turnId: id(2), attemptId: id(11), model: model()});
  apply(projection, {type: 'modelResponseStarted', turnId: id(2), attemptId: id(11), responseId: 'new', model: null});
  assert.throws(() => apply(projection, {type: 'reasoningSummaryDelta', turnId: id(2), itemId: id(20), summaryIndex: ReasoningSummaryIndex.from(0n), text: 'wrong attempt'}), invalidTransition);
  assert.throws(() => apply(projection, {type: 'itemAccepted', turnId: id(2), itemId: id(20), kind: {type: 'reasoningSummary', parts: []}, text: '', phase: null, source: {attemptId: id(11), ordinal: 0, providerItemId: 'wrong-owner', providerDataJson: null}}), invalidTransition);
  apply(projection, {type: 'itemAccepted', turnId: id(2), itemId: id(20), kind: {type: 'reasoningSummary', parts: []}, text: '', phase: null, source: null});
  assert.equal(itemAt(projection, 20).modelAttemptId, id(10));
});
test('standalone_source_null_summary_is_a_complete_common_fact_without_a_draft_attempt', () => {
  const events = fixtureEvents('agent-reasoning-summary-v1.json');
  const first = events[0]; assert.ok(first !== undefined); const fresh = new ConversationProjection(id(1)); fresh.apply(first);
  fresh.apply(event(2, {type: 'itemAccepted', turnId: id(2), itemId: id(20), kind: {type: 'reasoningSummary', parts: []}, text: '', phase: null, source: null}));
  assert.equal(itemAt(fresh, 20).modelAttemptId, null);
});
test('messages_and_summaries_share_one_provider_item_identity_namespace', () => {
  for (const summaryFirst of [true, false]) {
    const reasoning = done('same', 'first'), message: ModelStreamEvent = {kind: 'outputItemDone', item: {canonicalItemId: null, native: null, normalized: {type: 'message', itemId: 'same', text: 'first', phase: null}}};
    const [first, second] = summaryFirst ? [reasoning, message] : [message, reasoning]; assert.ok(first !== undefined && second !== undefined);
    const stream = assembler(1024n); stream.push(first); assert.throws(() => stream.push(second), code('InvalidStream')); assert.equal(stream.completedItems().length, 1);
  }
});
test('wider_historical_summary_ids_remain_valid_for_checkpoint_and_request_replay', () => {
  const item = summary('名'.repeat(257), 'fact', 0n, 4n); validateCompletedModelItem(item);
  const messages: ModelMessage[] = [{kind: 'canonicalOutput', item}];
  assert.deepEqual(restoreMessages(storeMessages(messages), () => null), messages); validateRequest(messages);
});
