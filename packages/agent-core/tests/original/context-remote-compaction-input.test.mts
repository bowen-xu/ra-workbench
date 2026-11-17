// Original remote_compaction_input.rs inline assertions, c54f796; not an executed migration gate.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ContextAccounting, ContextTokenEstimator} from '../../src/context/accounting.mts';
import {prepareModelInput, prepareRemoteInput} from '../../src/context/remote-compaction-input.mts';
import {ModelError} from '../../src/model/types.mts';
import type {ModelMessage} from '../../src/model/types.mts';
import {utf8Length} from '../../src/primitives.mts';
const TRUNCATED = 'Output exceeded the available model context and was truncated';
class Bytes extends ContextTokenEstimator {
  estimate(messages: readonly ModelMessage[]): bigint {return messages.reduce((sum, item) => sum + (item.kind === 'toolResult' ? utf8Length(item.content) : item.kind === 'system' ? utf8Length(item.text) : 1n), 0n);}
}
const output = (id: string): ModelMessage => ({kind: 'toolResult', callId: id, content: 'large'.repeat(100), isError: true});
const accounting = (modelId: string, capacity: bigint | null): ContextAccounting => new ContextAccounting({model: {providerId: 'fixture', modelId, revision: null},
  budget: capacity === null ? null : {context_window_tokens: capacity, effective_percent: 50, configured_trigger_tokens: null, output_reserve_tokens: 1n}, unknown_window_trigger_tokens: null, estimator: new Bytes()});
test('each_producer_prepares_a_fresh_clone_with_its_own_effective_window', () => {
  const source: ModelMessage[] = [{kind: 'system', text: 'rules'}, output('one'), output('two')], old = accounting('old', 400n), current = accounting('current', 2400n);
  const oldInput = prepareModelInput(old.model, old, source, [], null); assert.ok(new Bytes().estimate(oldInput) <= 200n);
  const fallback = prepareModelInput(current.model, current, source, [], null); assert.deepEqual(fallback, source); assert.notDeepEqual(oldInput, fallback); assert.deepEqual(source[2], output('two'));
});
test('unknown_producer_capacity_does_not_borrow_a_consumer_window', () => {
  const source = [output('one')], old = accounting('old', null), consumer = accounting('current', 200n);
  assert.deepEqual(prepareModelInput(old.model, old, source, [], null), source);
  assert.throws(() => prepareModelInput(old.model, consumer, source, [], null), error => error instanceof ModelError && error.code === 'InvalidRequest');
  const invalid = accounting('old', 0n); assert.throws(() => prepareModelInput(old.model, invalid, source, [], null), error => error instanceof ModelError && error.code === 'InvalidRequest');
});
test('trims_only_until_fit_preserving_status_identity_and_original_input', () => {
  const input: ModelMessage[] = [{kind: 'system', text: 'rules'}, output('first'), output('last')], result = prepareRemoteInput(input, [], null, new Bytes(), 600n);
  assert.deepEqual(result[1], input[1]); assert.deepEqual(result[2], {kind: 'toolResult', callId: 'last', content: TRUNCATED, isError: true}); assert.deepEqual(input[2], output('last'));
});
test('does_not_search_past_a_non_output_even_when_history_still_exceeds_window', () => {
  const input: ModelMessage[] = [output('earlier'), {kind: 'system', text: 'boundary'}, output('tail')], result = prepareRemoteInput(input, [], null, new Bytes(), 100n);
  assert.deepEqual(result[0], input[0]); assert.deepEqual(result[1], input[1]); assert.ok(new Bytes().estimate(result) > 100n);
});
test('rewrites_multiple_contiguous_results_without_removing_calls_or_rules', () => {
  const input: ModelMessage[] = [{kind: 'system', text: 'rules'}, output('one'), output('two')], result = prepareRemoteInput(input, [], null, new Bytes(), 200n);
  assert.deepEqual(result[0], input[0]); assert.equal(result.length, input.length); assert.ok(new Bytes().estimate(result) <= 200n);
});
test('unknown_modality_costs_do_not_trigger_destructive_rewriting', () => {
  class Unknown extends ContextTokenEstimator {estimate(): null {return null;}}
  const input = [output('one')]; assert.deepEqual(prepareRemoteInput(input, [], null, new Unknown(), 1n), input); assert.deepEqual(prepareRemoteInput(input, [], null, new Bytes(), 1000n), input);
});
