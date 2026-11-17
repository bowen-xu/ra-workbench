// Original accounting/prefill/tests.rs assertions, c54f796; not executed during source transfer.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ContextAccounting, PrefillScopedEstimator, ServerObservedEstimator, Utf8JsonTokenEstimator} from '../../src/context/accounting.mts';
import {compactionLimits, compactionLimitsForScope} from '../../src/context/compaction-strategy.mts';
import type {CompactionBudget} from '../../src/context/compaction-strategy.mts';
import {ModelError} from '../../src/model/types.mts';
import {text, usage, window} from './accounting-fixture.mts';
import {uuid} from './projection-fixture.mts';
function bodyGrowthTriggers(unknownWindow: boolean): void {
  const model = {providerId: 'test', modelId: 'test', revision: null};
  const estimator = new PrefillScopedEstimator(new ServerObservedEstimator(new Utf8JsonTokenEstimator()));
  const accounting = new ContextAccounting({model, unknown_window_trigger_tokens: unknownWindow ? 60n : null,
    budget: unknownWindow ? null : {context_window_tokens: 1000n, effective_percent: 95, configured_trigger_tokens: 60n, output_reserve_tokens: 50n}, estimator});
  const messages = [text('prefix')]; assert.equal(accounting.shouldCompact(model, messages, []), false);
  estimator.observe(messages, [], usage(100n, 59n), null); assert.equal(accounting.shouldCompact(model, messages, []), false);
  estimator.observe(messages, [], usage(159n, 1n), null); assert.equal(accounting.shouldCompact(model, messages, []), true);
  assert.doesNotThrow(() => accounting.check(model, messages, []));
}
test('body_growth_triggers_before_full_window_is_exhausted', () => bodyGrowthTriggers(false));
test('unknown_window_body_threshold_counts_growth_without_hard_capacity', () => bodyGrowthTriggers(true));
test('composed_active_usage_counts_first_output_as_body_growth', () => {
  const estimator = new PrefillScopedEstimator(new ServerObservedEstimator(new Utf8JsonTokenEstimator())), messages = [text('prefill')];
  const initial = estimator.estimateWindow(messages, [], null); assert.equal(estimator.autoCompactionTokens(initial, null), 0n);
  estimator.observe(messages, [], usage(100n, 40n), null); const active = estimator.estimateWindow(messages, [], null);
  assert.equal(active, 140n); assert.equal(estimator.autoCompactionTokens(active, null), 40n);
});
test('installing_a_new_window_resets_estimated_and_observed_prefill', () => {
  const base = window(), checkpoint = {...base, binding: {...base.binding, strategy_id: 'text', model: {providerId: 'test', modelId: 'test', revision: null}}};
  const estimator = new PrefillScopedEstimator(new Utf8JsonTokenEstimator()); estimator.observe([], [], usage(100n, 20n), checkpoint);
  assert.equal(estimator.autoCompactionTokens(150n, checkpoint), 50n); const next = {...checkpoint, window_id: uuid(4)};
  assert.equal(estimator.autoCompactionTokens(40n, next), 0n); estimator.observe([], [], usage(30n, 10n), next);
  assert.equal(estimator.autoCompactionTokens(40n, next), 10n); assert.equal(estimator.autoCompactionTokens(200n, null), 0n);
});
test('first_input_observation_replaces_estimate_but_not_with_output', () => {
  const e = new PrefillScopedEstimator(new Utf8JsonTokenEstimator()); assert.equal(e.autoCompactionTokens(100n, null), 0n);
  assert.equal(e.autoCompactionTokens(140n, null), 40n); e.observe([], [], usage(120n, 40n), null);
  assert.equal(e.autoCompactionTokens(160n, null), 40n); e.observe([], [], usage(200n, 10n), null);
  assert.equal(e.autoCompactionTokens(210n, null), 90n); assert.equal(e.autoCompactionTokens(50n, null), 0n); assert.equal(e.autoCompactionTokens(null, null), null);
});
test('unknown_input_does_not_freeze_prefill_and_observation_can_come_first', () => {
  const e = new PrefillScopedEstimator(new Utf8JsonTokenEstimator()); e.observe([], [], usage(null, 40n), null);
  assert.equal(e.autoCompactionTokens(100n, null), 0n); e.observe([], [], usage(90n, null), null); assert.equal(e.autoCompactionTokens(110n, null), 20n);
  const fresh = new PrefillScopedEstimator(new Utf8JsonTokenEstimator()); fresh.observe([], [], usage(90n, null), null); assert.equal(fresh.autoCompactionTokens(110n, null), 20n);
});
test('explicit_body_threshold_is_not_clamped_and_full_window_still_triggers', () => {
  const budget: CompactionBudget = {context_window_tokens: 1000n, effective_percent: 95, configured_trigger_tokens: 980n, output_reserve_tokens: 50n};
  assert.deepEqual(compactionLimits(budget), [900n, 950n]); assert.deepEqual(compactionLimitsForScope(budget, 'body_after_prefix'), [980n, 950n]);
  const model = {providerId: 'test', modelId: 'test', revision: null}, accounting = new ContextAccounting({unknown_window_trigger_tokens: null, model, budget,
    estimator: new PrefillScopedEstimator(new Utf8JsonTokenEstimator())});
  assert.equal(accounting.shouldCompact(model, [text('short')], []), false); const oversized = [text('a'.repeat(4000))];
  assert.equal(accounting.shouldCompact(model, oversized, []), true); assert.throws(() => accounting.check(model, oversized, []), error => error instanceof ModelError && error.code === 'BudgetExceeded');
});
