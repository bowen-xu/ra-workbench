// Original context/accounting/tests.rs assertions, c54f796. No execution until the complete source pass.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {encodeCanonicalJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {ContextTokenEstimator, Utf8JsonTokenEstimator} from '../../src/context/accounting.mts';
import type {CompactionOutput} from '../../src/context/compaction-strategy.mts';
import {ModelError} from '../../src/model/types.mts';
import type {ModelMessage, ToolDefinition} from '../../src/model/types.mts';
import {budget, model, policy, text, window} from './accounting-fixture.mts';
const fails = (code: ModelError['code'], run: () => unknown): void => {assert.throws(run, error => error instanceof ModelError && error.code === code);};
test('text_handoff_is_counted_by_the_new_model_without_rebinding_provenance', () => {
  const accounting = policy(budget()), saved = window({kind: 'text_summary', value: 'portable evidence'});
  const checkpoint = {...saved, binding: {...saved.binding, model: {...saved.binding.model, providerId: 'previous-provider'}}};
  const messages = [text('portable evidence')]; assert.doesNotThrow(() => accounting.checkWindow(model(), messages, [], checkpoint));
  assert.equal(checkpoint.binding.model.providerId, 'previous-provider');
  const opaque = {...checkpoint, binding: {...checkpoint.binding, kind: 'remote_opaque' as const}, output: {kind: 'remote_opaque' as const, value: {encrypted_content: 'opaque'}}};
  fails('InvalidRequest', () => accounting.estimateWindow(model(), messages, [], opaque));
});
test('explicit_unknown_window_threshold_is_not_a_guessed_hard_capacity', () => {
  const accounting = policy(null); accounting.unknown_window_trigger_tokens = 100n;
  const small = [text('short')], large = [text('a'.repeat(1000))];
  assert.equal(accounting.shouldCompact(model(), small, []), false); assert.equal(accounting.shouldCompact(model(), large, []), true);
  assert.doesNotThrow(() => accounting.check(model(), large, [])); assert.equal(accounting.budget, null);
  const known = policy(budget()); known.unknown_window_trigger_tokens = 1n; assert.equal(known.shouldCompact(model(), small, []), false);
  accounting.unknown_window_trigger_tokens = 0n; fails('InvalidRequest', () => accounting.shouldCompact(model(), large, [])); fails('InvalidRequest', () => accounting.check(model(), large, []));
});
test('unknown_window_trigger_does_not_make_unknown_image_usage_zero', () => {
  const accounting = policy(null); accounting.unknown_window_trigger_tokens = 1n;
  const messages: ModelMessage[] = [{kind: 'user', content: [{kind: 'image', mediaType: 'image/png', bytes: new Uint8Array([1, 2])}], sourceItemId: null}];
  assert.equal(accounting.estimate(model(), messages, []), null); assert.equal(accounting.shouldCompact(model(), messages, []), false);
});
test('unknown_opaque_state_is_not_zero_and_text_summary_is_not_double_counted', () => {
  const accounting = policy(budget()), messages = [text('summary')], saved = window();
  assert.equal(accounting.estimateWindow(model(), messages, [], saved), accounting.estimate(model(), messages, []));
  const opaque = window({kind: 'remote_opaque', value: {state: 'opaque'}}); assert.equal(accounting.estimateWindow(model(), messages, [], opaque), null);
  const incompatible = {...opaque, binding: {...opaque.binding, model: {...opaque.binding.model, revision: 'incompatible'}}};
  fails('InvalidRequest', () => accounting.estimateWindow(model(), messages, [], incompatible));
});
class StateCost extends ContextTokenEstimator {
  constructor(readonly cost: bigint) {super();}
  estimate(messages: readonly ModelMessage[], tools: readonly ToolDefinition[]): bigint | null {return new Utf8JsonTokenEstimator().estimate(messages, tools);}
  override estimateCompaction(_output: CompactionOutput): bigint {return this.cost;}
}
test('injected_state_cost_triggers_compaction_and_checks_replacement_without_accumulation', () => {
  const accounting = policy(budget()); accounting.estimator = new StateCost(900n); const opaque = window({kind: 'remote_opaque', value: {state: 'opaque'}});
  assert.equal(accounting.shouldCompact(model(), [], []), false); assert.equal(accounting.shouldCompactWindow(model(), [], [], opaque), true);
  assert.doesNotThrow(() => accounting.checkWindow(model(), [], [], opaque)); accounting.estimator = new StateCost(951n);
  fails('BudgetExceeded', () => accounting.checkWindow(model(), [], [], opaque)); accounting.estimator = new StateCost(10n);
  assert.equal(accounting.estimateWindow(model(), [], [], opaque), 10n); assert.doesNotThrow(() => accounting.checkWindow(model(), [], [], opaque));
  accounting.estimator = new StateCost((1n << 64n) - 1n); fails('BudgetExceeded', () => accounting.estimateWindow(model(), [{kind: 'system', text: 'rules'}], [], opaque));
});
test('counts_utf8_json_escaping_rules_calls_and_tool_schemas', () => {
  const messages: ModelMessage[] = [{kind: 'system', text: '中文\n"rules"'}], estimator = new Utf8JsonTokenEstimator();
  const expected = (BigInt(encodeCanonicalJsonValue({role: 'system', content: '中文\n"rules"'}).length) + 3n) / 4n;
  assert.equal(estimator.estimate(messages, []), expected);
  const tool: ToolDefinition = {namespace: null, name: 'read', description: 'evidence', parameters: {type: 'object'}};
  assert.ok((estimator.estimate(messages, [tool]) ?? 0n) > expected);
  messages.push({kind: 'assistant', phase: null, content: [], toolCalls: [{namespace: null, rawArgumentsJson: null, callId: 'call', name: 'read', arguments: {path: 'paper'}}]});
  messages.push({kind: 'toolResult', callId: 'call', content: 'verified source', isError: false}); assert.ok((estimator.estimate(messages, []) ?? 0n) > expected);
});
test('unknown_images_or_windows_do_not_become_zero_or_guessed_capacity', () => {
  const image: ModelMessage = {kind: 'user', content: [{kind: 'image', mediaType: 'image/png', bytes: new Uint8Array(1024).fill(1)}], sourceItemId: null};
  const accounting = policy(budget()); assert.equal(accounting.estimate(model(), [image], []), null); assert.equal(accounting.shouldCompact(model(), [image], []), false);
  const messages: ModelMessage[] = [{kind: 'system', text: 'x'.repeat(8000)}]; assert.ok((policy(null).estimate(model(), messages, []) ?? 0n) > 1000n);
  assert.equal(policy(null).shouldCompact(model(), messages, []), false); assert.doesNotThrow(() => policy(null).check(model(), messages, []));
});
test('trigger_and_request_capacity_follow_the_effective_window', () => {
  const accounting = policy(budget()), messages: ModelMessage[] = [{kind: 'system', text: 'x'.repeat(3400)}];
  assert.equal(accounting.shouldCompact(model(), messages, []), false); assert.doesNotThrow(() => accounting.check(model(), messages, []));
  fails('InvalidRequest', () => accounting.estimate({...model(), revision: 'other'}, messages, []));
  fails('InvalidRequest', () => policy({...budget(), effective_percent: 0}).check(model(), [], []));
});
test('successive_requests_are_estimated_without_accumulating_billed_usage', () => {
  const accounting = policy(budget()), old: ModelMessage[] = [{kind: 'system', text: 'x'.repeat(3600)}], compact: ModelMessage[] = [{kind: 'system', text: 'rules'}, text('summary')];
  assert.equal(accounting.shouldCompact(model(), old, []), true); assert.equal(accounting.shouldCompact(model(), compact, []), false);
});
