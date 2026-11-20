// Full original context/token_budget/tests.rs assertions, c54f796; execute after whole-source transfer.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {defaultTokenBudgetSettings, remainingTokenBudgetMessage, tokenBudgetStatusFromUsage, TokenBudgetPolicy, TokenBudgetWindow} from '../../src/context/token-budget.mts';
import {ContextAccounting, ContextTokenEstimator, PrefillScopedEstimator} from '../../src/context/accounting.mts';
import {ModelError} from '../../src/model/types.mts';
import type {ModelMessage} from '../../src/model/types.mts';
import {utf8Length} from '../../src/primitives.mts';
import {uuid as id} from './projection-fixture.mts';
const policy = (): TokenBudgetPolicy => TokenBudgetPolicy.resolve({...defaultTokenBudgetSettings(), reminder_threshold_tokens: 20n,
  reminder_message_template: 'Remain {n_remaining}; save {n_remaining}', auto_compact_fallback_prompt: 'save notes before reset', auto_compact_fallback_buffer_tokens: 50n});
const status = (active: bigint): ReturnType<typeof tokenBudgetStatusFromUsage> => tokenBudgetStatusFromUsage(active, active, 100n, 200n, 50n);
test('abandoned_proposal_preserves_once_claims_and_new_window_request', () => {
  const window = TokenBudgetWindow.initial(id(1));
  const abandoned = window.preparePostSampling(policy(), status(100n), false); assert.notEqual(abandoned.decision().reminder, null); assert.notEqual(abandoned.decision().fallback, null);
  const committed = window.commitPostSampling(window.preparePostSampling(policy(), status(100n), false)); assert.ok(committed.reminder !== null && committed.fallback !== null);
  const once = window.preparePostSampling(policy(), status(100n), false); assert.equal(once.decision().reminder, null); assert.equal(once.decision().fallback, null);
  window.requestNewContextWindow(); const abandonedRollover = window.preparePostSampling(policy(), status(10n), true);
  assert.ok(abandonedRollover.decision().rollover); assert.ok(window.takeNewContextWindowRequest());
});
test('stale_proposal_cannot_overwrite_new_request_or_window_identity', () => {
  const window = TokenBudgetWindow.initial(id(1)), old = window.preparePostSampling(policy(), status(100n), false);
  window.requestNewContextWindow(); assert.throws(() => window.commitPostSampling(old)); assert.ok(window.takeNewContextWindowRequest());
  const stale = window.preparePostSampling(policy(), status(100n), false); window.advance(id(2)); assert.throws(() => window.commitPostSampling(stale)); assert.equal(window.id(), id(2));
  const fresh = window.preparePostSampling(policy(), status(100n), false); assert.ok(fresh.decision().reminder !== null && fresh.decision().fallback !== null);
});
test('only_one_of_two_prepared_claims_can_commit', () => {
  const window = TokenBudgetWindow.initial(id(1)), first = window.preparePostSampling(policy(), status(100n), false), second = window.preparePostSampling(policy(), status(100n), false);
  assert.notEqual(window.commitPostSampling(first).fallback, null); assert.throws(() => window.commitPostSampling(second)); assert.equal(window.postSampling(policy(), status(100n), false).fallback, null);
});
test('buffered_budget_preserves_unbuffered_remaining_and_forces_at_either_limit', () => {
  assert.equal(status(99n).base_window_tokens_remaining, 1n); assert.equal(status(100n).base_window_tokens_remaining, 0n);
  assert.equal(status(149n).token_limit_reached, false); assert.equal(status(150n).token_limit_reached, true);
  const hard = tokenBudgetStatusFromUsage(200n, 3n, 100n, 200n, 50n); assert.equal(hard.base_window_tokens_remaining, 0n); assert.ok(hard.full_context_window_limit_reached && hard.token_limit_reached);
  const max = (1n << 64n) - 1n, noLimit = tokenBudgetStatusFromUsage(max, max, null, null, 50n);
  assert.equal(noLimit.base_window_tokens_remaining, null); assert.equal(noLimit.token_limit_reached, false); assert.ok(remainingTokenBudgetMessage(noLimit).includes('unknown'));
  const noUsage = tokenBudgetStatusFromUsage(null, null, 100n, 200n, 0n); assert.equal(noUsage.base_window_tokens_remaining, null); assert.equal(noUsage.token_limit_reached, false);
});
test('reminder_and_fallback_are_independent_once_claims_reset_after_installation', () => {
  const window = TokenBudgetWindow.initial(id(1)), p = policy(), first = window.postSampling(p, status(80n), true);
  assert.equal(first.reminder, 'Remain 20; save 20'); assert.equal(first.fallback, null); assert.equal(first.rollover, false);
  const second = window.postSampling(p, status(100n), true); assert.equal(second.reminder, null); assert.equal(second.fallback, 'save notes before reset');
  const repeat = window.postSampling(p, status(140n), true); assert.equal(repeat.reminder, null); assert.equal(repeat.fallback, null); assert.equal(repeat.rollover, false);
  assert.ok(window.postSampling(p, status(150n), true).rollover); window.advance(id(2)); assert.deepEqual([window.number(), window.firstId(), window.previousId(), window.id()], [1n, id(1), id(1), id(2)]);
  const fresh = window.postSampling(p, status(100n), true); assert.ok(fresh.reminder !== null && fresh.fallback !== null);
});
test('new_context_only_requests_and_natural_end_does_not_consume_it', () => {
  const window = TokenBudgetWindow.initial(id(1)); window.requestNewContextWindow(); assert.equal(window.id(), id(1));
  assert.equal(window.postSampling(policy(), status(10n), false).rollover, false); assert.equal(window.number(), 0n);
  assert.ok(window.postSampling(policy(), status(10n), true).rollover); assert.equal(window.postSampling(policy(), status(10n), true).rollover, false);
  window.advance(id(2)); assert.equal(window.postSampling(policy(), status(10n), true).rollover, false);
});
test('fallback_is_suppressed_by_pending_reset_and_hard_or_buffer_exhaustion', () => {
  for (let mode = 0; mode < 3; mode++) {
    const window = TokenBudgetWindow.initial(id(1)); if (mode === 0) window.requestNewContextWindow();
    const usage = mode === 0 ? status(100n) : mode === 1 ? status(150n) : tokenBudgetStatusFromUsage(200n, 10n, 100n, 200n, 50n);
    const decision = window.postSampling(policy(), usage, true); assert.ok(decision.rollover && decision.fallback === null);
  }
  const ended = TokenBudgetWindow.initial(id(1)).postSampling(policy(), status(150n), false); assert.equal(ended.rollover, false); assert.equal(ended.fallback, null); assert.notEqual(ended.reminder, null);
});
test('restored_window_has_fresh_runtime_claims_and_rejects_invalid_identity_changes', () => {
  const window = TokenBudgetWindow.restore(3n, id(1), id(2), id(3)); assert.notEqual(window.postSampling(policy(), status(100n), true).fallback, null);
  for (const invalid of [id(0), id(1), id(2), id(3)]) {assert.throws(() => window.advance(invalid)); assert.equal(window.id(), id(3)); assert.equal(window.postSampling(policy(), status(100n), true).fallback, null);}
  assert.throws(() => TokenBudgetWindow.restore(0n, id(1), id(2), id(1))); assert.throws(() => TokenBudgetWindow.restore(1n, id(1), null, id(2))); assert.throws(() => TokenBudgetWindow.initial(id(0)));
});
test('configured_buffer_without_prompt_is_inactive_and_prompt_requires_positive_buffer', () => {
  const settings = {...defaultTokenBudgetSettings(), auto_compact_fallback_buffer_tokens: 50n}; assert.deepEqual(TokenBudgetPolicy.resolve(settings).settings(), settings);
  assert.equal(TokenBudgetPolicy.resolve({...settings, auto_compact_fallback_prompt: '  \n '}).fallbackBufferTokens(), 0n);
  assert.throws(() => TokenBudgetPolicy.resolve({...defaultTokenBudgetSettings(), auto_compact_fallback_prompt: 'save'}));
  for (const change of [{reminder_threshold_tokens: 0n}, {auto_compact_fallback_buffer_tokens: 0n}, {reminder_message_template: ' '}]) assert.throws(() => TokenBudgetPolicy.resolve({...defaultTokenBudgetSettings(), ...change}));
});
test('message_limits_are_utf8_bytes_and_never_silently_truncated', () => {
  const value = '界'.repeat(667);
  for (const change of [{reminder_message_template: value}, {guidance_message: value}, {auto_compact_fallback_prompt: value, auto_compact_fallback_buffer_tokens: 1n}]) assert.throws(() => TokenBudgetPolicy.resolve({...defaultTokenBudgetSettings(), ...change}));
  const settings = {...defaultTokenBudgetSettings(), guidance_message: 'x'.repeat(2000)}; assert.deepEqual(TokenBudgetPolicy.resolve(settings).settings(), settings);
});
class Bytes extends ContextTokenEstimator {
  estimate(messages: readonly ModelMessage[]): bigint {return messages.reduce((total, message) => total + (message.kind === 'system' ? utf8Length(message.text) : 0n), 0n);}
}
test('exact_model_accounting_and_existing_prefill_port_determine_scoped_remaining', () => {
  const model = {providerId: 'fixture', modelId: 'model', revision: 'v1'}, estimator = new PrefillScopedEstimator(new Bytes());
  const accounting = new ContextAccounting({model, budget: {context_window_tokens: 2000n, effective_percent: 100, configured_trigger_tokens: 500n, output_reserve_tokens: 100n}, unknown_window_trigger_tokens: null, estimator});
  assert.equal(estimator.autoCompactionScope(), 'body_after_prefix'); const p = policy(), messages: ModelMessage[] = [{kind: 'system', text: 'x'.repeat(200)}];
  assert.equal(p.status(accounting, model, messages, [], null).base_window_tokens_remaining, 500n); estimator.observe([], [], {inputTokens: 100n, outputTokens: 25n}, null);
  const next = p.status(accounting, model, messages, [], null); assert.equal(next.auto_compact_scope_tokens, 100n); assert.equal(next.base_window_tokens_remaining, 400n); assert.equal(next.full_context_window_limit, 2000n);
  assert.throws(() => p.status(accounting, {...model, revision: null}, [], [], null), error => error instanceof ModelError && error.code === 'InvalidRequest');
});
test('injected_unknown_capacity_and_usage_remain_distinct_from_zero_remaining', () => {
  class Unknown extends ContextTokenEstimator {estimate(): null {return null;}}
  const model = {providerId: 'fixture', modelId: 'model', revision: null}, accounting: ContextAccounting = new ContextAccounting({model, budget: null, unknown_window_trigger_tokens: 100n, estimator: new Unknown()});
  const p = policy(), unknown = p.status(accounting, model, [], [], null); assert.equal(unknown.base_window_tokens_remaining, null);
  const window = TokenBudgetWindow.initial(id(1)), decision = window.postSampling(p, unknown, true); assert.equal(decision.rollover, false); assert.equal(decision.reminder, null); assert.equal(decision.fallback, null);
  accounting.estimator = new Bytes(); const known = p.status(accounting, model, [{kind: 'system', text: 'x'.repeat(100)}], [], null);
  assert.equal(known.full_context_window_limit, null); assert.equal(known.base_window_tokens_remaining, 0n); assert.notEqual(window.postSampling(p, known, true).fallback, null);
  accounting.unknown_window_trigger_tokens = 0n; assert.throws(() => p.status(accounting, model, [], [], null));
});
test('buffer_arithmetic_saturates_without_turning_hard_capacity_into_spare_space', () => {
  const max = (1n << 64n) - 1n, hard = tokenBudgetStatusFromUsage(100n, 99n, 100n, 100n, max);
  assert.ok(hard.token_limit_reached && hard.full_context_window_limit_reached); assert.equal(hard.base_window_tokens_remaining, 0n);
  assert.equal(tokenBudgetStatusFromUsage(99n, 99n, 100n, null, max).token_limit_reached, false);
});
test('guidance_renders_as_an_independent_fragment_without_rewriting_host_text', () => {
  const text = '  Keep durable notes.\nUse source anchors.  ', p = TokenBudgetPolicy.resolve({...defaultTokenBudgetSettings(), guidance_message: text});
  assert.equal(p.guidanceFragment(), `<context_window_guidance>\n${text}\n</context_window_guidance>`);
  for (const guidance_message of [null, ' \n\t']) assert.equal(TokenBudgetPolicy.resolve({...defaultTokenBudgetSettings(), guidance_message}).guidanceFragment(), null);
});
