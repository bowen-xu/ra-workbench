/** Three run_manager/lifecycle.rs cases and run_manager.rs retry contract. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {AiRunManager} from '../../../../src/ai/run-manager/lifecycle.mts';
import {GenerationStorageUnknown} from '../../../../src/ai/generation-storage-failure.mts';
import {AiError} from '../../../../src/ai/error.mts';
import {ProviderError} from '../../../../src/ai/provider/model.mts';
import {legacyRetryDelay} from '../../../../src/ai/run-manager.mts';
import type {RetryPolicy} from '@research-assistant/agent-core/resilience';
test('generation_storage_unknown_keeps_original_identity_and_first_diagnostic', () => {
  const manager = new AiRunManager(), run = randomUUID();
  for (const cause of ['sql_commit_outcome_unknown', 'later_failure']) manager.rememberTerminalUnknown(new AiError('GenerationStorageUnknown', GenerationStorageUnknown.unsettled(run, 'evidence_bundle', 'commit', cause)));
  const error = manager.terminalUnknown(run); assert.ok(error); assert.equal(error.code(), 'data_operation_outcome_unknown');
  for (const part of [run, 'evidence_bundle', 'sql_commit_outcome_unknown']) assert.ok(error.message.includes(part));
  assert.ok(!error.message.includes('later_failure')); assert.equal(manager.terminalUnknown('another-run'), null);
});
test('terminal_unknown_keeps_original_diagnostic_for_only_its_run', () => {
  const manager = new AiRunManager(), original = randomUUID(), other = randomUUID();
  manager.rememberTerminalUnknown(new AiError('RunTerminalUnknown', {runId: original, phase: 'commit', safeCause: 'sql_commit_outcome_unknown', priorCode: null, sqliteCode: 'ConstraintViolation', sqliteExtendedCode: 787}));
  manager.rememberTerminalUnknown(new AiError('RunTerminalUnknown', {runId: original, phase: 'rollback', safeCause: 'later_failure', priorCode: null, sqliteCode: null, sqliteExtendedCode: null}));
  const error = manager.clone().terminalUnknown(original); assert.ok(error); assert.equal(error.code(), 'ai_run_terminal_outcome_unknown');
  for (const part of [original, 'sql_commit_outcome_unknown', '787']) assert.ok(error.message.includes(part)); assert.equal(manager.terminalUnknown(other), null);
});
test('legacy_run_projection_does_not_globally_serialize_conversations', async () => {
  const manager = new AiRunManager(), first = manager.register('run-1'), second = manager.register('run-2');
  assert.throws(() => manager.register('run-1')); assert.equal(await manager.cancel('run-1'), true);
  assert.equal(first.isCancelled(), true); assert.equal(second.isCancelled(), false);
  // Original same-module cfg(test) cleanup on the same registry owner.
  const remove: unknown = Reflect.get(manager, 'remove'); assert.ok(typeof remove === 'function');
  Reflect.apply(remove, manager, ['run-1']); Reflect.apply(remove, manager, ['run-2']);
});
test('legacy_retry_uses_shared_policy_and_provider_retry_after_floor', () => {
  const policy: RetryPolicy = {max_attempts: 2, base_delay_ms: 250n, max_delay_ms: 2000n};
  const error = ProviderError.withRetryAfter('RateLimited', 900n); assert.equal(legacyRetryDelay(policy, error, 0), 900n);
  assert.equal(legacyRetryDelay(policy, error, 1), null); assert.equal(legacyRetryDelay(policy, ProviderError.new('InvalidRequest'), 0), null);
});
