// Original token_budget/tools/tests.rs, c54f796; true host/registry ports, source-transfer stage only.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {GET_CONTEXT_REMAINING, NEW_CONTEXT, TokenBudgetTools} from '../../src/context/token-budget/tools.mts';
import type {TokenBudgetToolRuntime} from '../../src/context/token-budget/tools.mts';
import {defaultTokenBudgetSettings, TokenBudgetPolicy, TokenBudgetWindow} from '../../src/context/token-budget.mts';
import {RunError} from '../../src/runner/index.mts';
import {ToolRegistry, ToolRegistryError} from '../../src/tool-registry.mts';
import {ModelError} from '../../src/model/types.mts';
import type {ToolCall} from '../../src/model/types.mts';
import {uuid} from './projection-fixture.mts';
class Runtime implements TokenBudgetToolRuntime {
  readonly window = TokenBudgetWindow.initial(uuid(1)); reject = false;
  constructor(readonly remaining: bigint | null) {}
  async requestNewWindow(): Promise<void> {if (this.reject) throw new RunError('Model', new ModelError('Canceled')); this.window.requestNewContextWindow();}
  async tokensRemaining(): Promise<bigint | null> {if (this.reject) throw new RunError('Model', new ModelError('InvalidRequest')); return this.remaining;}
}
const call = (name: string): ToolCall => ({namespace: null, rawArgumentsJson: null, callId: 'call', name, arguments: {}});
const runFailure = (code: string): ((error: unknown) => boolean) => error => error instanceof RunError && error.code === code;
test('registration_is_opt_in_and_rejects_unknown_arguments_or_shadowing', async () => {
  const disabled = new TokenBudgetTools(null), empty = ToolRegistry.fromRegistrations([disabled.registration()]); assert.deepEqual(empty.definitions(), []);
  await assert.rejects(empty.authorizeAndExecute(call(NEW_CONTEXT)), runFailure('ToolNotFound')); await assert.rejects(disabled.authorizeAndExecute(call(NEW_CONTEXT)), runFailure('ToolRejected'));
  const runtime = new Runtime(9n), tools = new TokenBudgetTools(runtime), registry = ToolRegistry.fromRegistrations([tools.registration()]);
  assert.deepEqual(registry.definitions().map(tool => tool.name), [NEW_CONTEXT, GET_CONTEXT_REMAINING]);
  assert.throws(() => ToolRegistry.fromRegistrations([tools.registration(), tools.registration()]), error => error instanceof ToolRegistryError && error.code === 'DuplicateName');
  await assert.rejects(registry.authorizeAndExecute({...call(NEW_CONTEXT), arguments: {execute_now: true}}), runFailure('ToolArguments'));
  await assert.rejects(registry.authorizeAndExecute({...call(NEW_CONTEXT), arguments: null}), runFailure('ToolArguments')); await assert.rejects(registry.authorizeAndExecute(call('compact')), runFailure('ToolNotFound'));
});
test('new_context_sets_only_a_flag_and_rolls_over_at_a_followup_boundary', async () => {
  const runtime = new Runtime(9n), tools = new TokenBudgetTools(runtime), registry = ToolRegistry.fromRegistrations([tools.registration()]);
  const output = await registry.authorizeAndExecute(call(NEW_CONTEXT)); assert.equal(output.is_error, false); assert.ok(output.content.includes('without summarizing'));
  const window = runtime.window; assert.equal(window.id(), uuid(1)); const policy = TokenBudgetPolicy.resolve(defaultTokenBudgetSettings());
  const status = {active_context_tokens: 1n, auto_compact_scope_tokens: 1n, auto_compact_scope_limit: 10n, full_context_window_limit: 10n,
    base_window_tokens_remaining: 9n, full_context_window_limit_reached: false, token_limit_reached: false};
  assert.equal(window.postSampling(policy, status, false).rollover, false); assert.ok(window.postSampling(policy, status, true).rollover); assert.equal(window.id(), uuid(1));
  window.advance(uuid(2)); assert.equal(window.number(), 1n); assert.equal(window.postSampling(policy, status, true).rollover, false);
});
test('remaining_keeps_unknown_and_zero_distinct_and_propagates_host_failure', async () => {
  for (const [tokens, text] of [[null, 'unknown'], [0n, '0'], [9n, '9']] as const) {
    const runtime = new Runtime(tokens), tools = new TokenBudgetTools(runtime), output = await tools.authorizeAndExecute(call(GET_CONTEXT_REMAINING));
    assert.equal(output.content, `You have ${text} tokens left in this context window.`); assert.equal(runtime.window.id(), uuid(1));
  }
  const runtime = new Runtime(null); runtime.reject = true; const tools = new TokenBudgetTools(runtime);
  await assert.rejects(tools.authorizeAndExecute(call(NEW_CONTEXT)), error => error instanceof RunError && error.code === 'Model' && error.modelError?.code === 'Canceled');
  await assert.rejects(tools.authorizeAndExecute(call(GET_CONTEXT_REMAINING)), error => error instanceof RunError && error.code === 'Model' && error.modelError?.code === 'InvalidRequest');
});
