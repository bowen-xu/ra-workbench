// Original context/text_compaction_tests.rs assertions, Workbench c54f796.
import assert from 'node:assert/strict'; import {test} from 'node:test';
import {TextCompactionStrategy, validateCompactPrompt} from '../../src/context/text-compaction.mts';
import {prepareCompaction, CompactionFailure} from '../../src/context/compaction-strategy.mts';
import {ReasoningSummaryIndex} from '@research-assistant/agent-core/protocol';
import type {ModelStreamEvent} from '@research-assistant/agent-core/model';
import {request, events, transport} from './text-compaction-fixture.mts';
test('text_handoff_accepts_another_model_only_with_the_same_codec', () => {
  const binding = request().binding, strategy = TextCompactionStrategy.new(transport(events()), binding);
  const stored = {...binding, model: {providerId: 'other-provider', modelId: 'other-model', revision: 'previous'}};
  assert.equal(strategy.acceptsBinding(stored), true); assert.equal(strategy.acceptsBinding({...stored, state_schema: stored.state_schema + 1}), false);
  assert.equal(strategy.acceptsBinding({...binding, strategy_id: 'other-codec'}), false);
  assert.equal(strategy.acceptsBinding({...binding, kind: 'remote_opaque'}), false);
  assert.equal(strategy.acceptsBinding({...binding, model: {...binding.model, providerId: ''}}), false);
});
test('uses_full_snapshot_and_validates_completed_summary_without_installing_history', async () => {
  const input = request(), provider = transport(events()), strategy = TextCompactionStrategy.new(provider, input.binding);
  const candidate = await prepareCompaction(strategy, input); assert.deepEqual(candidate.output, {kind: 'text_summary', value: 'progress with paper:v3#paragraph-4'});
  assert.equal(candidate.usage.inputTokens, 500n); assert.equal(input.source.messages.length, 4); assert.equal(provider.requests.length, 1);
  const sent = provider.requests[0]; assert.equal(sent?.messages.length, 5); assert.deepEqual(sent?.tools, []); assert.equal(sent?.requestId, input.operation_id);
  const item = sent?.messages[3]; assert.equal(item?.kind, 'toolResult'); if (item?.kind === 'toolResult') assert.equal(item.content, 'verified evidence');
  assert.equal(provider.dropped, true);
});
test('incomplete_and_wrong_model_summaries_never_become_candidates', async () => {
  const incomplete = events(); incomplete.pop(); const changed = events(); changed[0] = {kind: 'started', responseId: 'other', actualModel: {...request().binding.model, providerId: 'another'}};
  for (const output of [incomplete, changed]) {const input = request(), strategy = TextCompactionStrategy.new(transport(output), input.binding); await assert.rejects(prepareCompaction(strategy, input));}
});
test('dropping_compaction_owns_and_drops_the_provider_stream', {timeout: 1000}, async () => {
  const input = request(), provider = transport(events()); provider.blocked = true;
  const strategy = TextCompactionStrategy.new(provider, input.binding), controller = new AbortController();
  const operation = prepareCompaction(strategy, input, controller.signal); await provider.started.promise;
  assert.equal(provider.requests.length, 1); assert.equal(provider.dropped, false); controller.abort(); await assert.rejects(operation);
  assert.equal(provider.dropped, true);
});
test('rejects_summary_tool_calls_without_executing_them', async () => {
  const input = request(), first = events()[0]; assert.notEqual(first, undefined); if (first === undefined) throw new Error('started');
  const strategy = TextCompactionStrategy.new(transport([first, {kind: 'toolCallStarted', callId: 'unwanted', name: 'read'}]), input.binding);
  await assert.rejects(prepareCompaction(strategy, input));
});
test('completed_summary_function_item_is_rejected_even_without_an_executor_loop', async () => {
  const input = request(), first = events()[0]; if (first === undefined) throw new Error('started');
  const strategy = TextCompactionStrategy.new(transport([first, {kind: 'outputItemDone', item: {canonicalItemId: null, native: null,
    normalized: {type: 'toolCall', callId: 'unwanted', name: 'read', rawArgumentsJson: '', namespace: null}}}, {kind: 'completed', reason: 'toolCalls', endTurn: null}]), input.binding);
  await assert.rejects(prepareCompaction(strategy, input), error => error instanceof CompactionFailure && error.code === 'InvalidOutput');
});
test('public_reasoning_never_becomes_the_text_compaction_result', async () => {
  for (const answer of ['', 'actual checkpoint']) {
    const input = request(), body = 'public reasoning only', first = events()[0]; if (first === undefined) throw new Error('started');
    const output: ModelStreamEvent[] = [first, {kind: 'outputItemDone', item: {canonicalItemId: null, native: null, normalized: {type: 'reasoningSummary',
      itemId: 'rs', text: body, parts: [{index: ReasoningSummaryIndex.from(0n), startByte: 0n, lenByte: BigInt(new TextEncoder().encode(body).length)}]}}}];
    if (answer !== '') output.push({kind: 'textDelta', text: answer}); output.push({kind: 'completed', reason: 'stop', endTurn: null});
    const candidate = await prepareCompaction(TextCompactionStrategy.new(transport(output), input.binding), input); assert.deepEqual(candidate.output, {kind: 'text_summary', value: answer});
  }
});
test('custom_compact_prompt_replaces_only_the_synthetic_handoff_input', async () => {
  const provider = transport(events()), source = request(), original = structuredClone(source.source.messages), prompt = '保留 DOI 和定位锚点。\n列出尚未完成的实验。';
  await prepareCompaction(TextCompactionStrategy.new(provider, source.binding).withCompactPrompt(prompt), source);
  const sent = provider.requests[0]; assert.deepEqual(sent?.messages.slice(0, original.length), original);
  assert.deepEqual(sent?.messages.at(-1), {kind: 'user', content: [{kind: 'text', text: prompt}], sourceItemId: null}); assert.deepEqual(sent?.tools, []);
});
test('custom_compact_prompt_rejects_empty_control_and_oversize_without_truncation', () => {
  for (const prompt of [' ', 'invalid\0prompt', 'x'.repeat(32 * 1024 + 1)]) assert.throws(() => validateCompactPrompt(prompt));
  assert.doesNotThrow(() => validateCompactPrompt('x'.repeat(32 * 1024))); assert.doesNotThrow(() => validateCompactPrompt('保留证据\n\t步骤'));
});
test('completed_empty_and_whitespace_suffixes_follow_text_supplier_contract', async () => {
  for (const suffix of ['', ' \n']) {const input = request(), output = events(); output[1] = {kind: 'textDelta', text: suffix}; if (suffix === '') output.splice(1, 1);
    const candidate = await prepareCompaction(TextCompactionStrategy.new(transport(output), input.binding), input); assert.deepEqual(candidate.output, {kind: 'text_summary', value: suffix});}
});
