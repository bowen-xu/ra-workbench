import {jsonField} from '@research-assistant/workbench-backend-sdk/rust-values';
import {object} from '../../serde-value.mts';
import {NativeHostError} from '../../../../src/runtime-plugins/native/diagnostics.mts';
/** Original paper_confirmation/runner.rs three unit-test bodies; private producer exports are deferred. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {encodePayload} from '@research-assistant/workbench-backend-sdk/paper-context-wire';
import {PaperConfirmationInputV1Serde, type PaperConfirmationInputV1 as Input} from '@research-assistant/workbench-backend-sdk/paper-confirmation/wire';
import {AiError, AiCommandError} from '../../../../src/ai/error.mts';
import {Flow, type DecisionOrigin} from '../../../../src/ai/structured-resource-validation/flow.mts';
import {Policy, sameRule, unsettled} from '../../../../src/runtime-plugins/literature-trace/service/paper-confirmation/runner.mts';
test('worker_failure_retains_unknown_outcome_and_only_known_identity', () => {
  const error = unsettled('selected-package'); assert.equal(error.code(), 'data_operation_outcome_unknown'); const value = AiCommandError.from(error).toJSON(), failure = object(value.nativeFailure);
  assert.equal(failure.code, 'plugin_host_source_worker_unsettled'); assert.equal(object(failure.paperConfirmation).outcome, 'unknown'); assert.equal(failure.packageKey, 'selected-package'); assert.equal(jsonField(failure, 'instanceId'), null); assert.equal(jsonField(failure, 'requestId'), null);
});
test('paper_and_nested_overview_undo_have_distinct_rule_identity', () => {
  const input = (paper: boolean): Input => ({kind: 'undoReplayKey', existingBatchId: null, requestedBatchId: 'batch', paper}); assert.equal(sameRule(input(true), input(false)), false); assert.equal(sameRule(input(false), input(false)), true);
});
test('changed_input_keeps_the_actual_observed_rule_identity', () => {
  const input: Input = {kind: 'undoReplayKey', existingBatchId: null, requestedBatchId: 'original-batch', paper: false}, origin: DecisionOrigin = {packageKey: 'a'.repeat(64), instanceId: 'instance', nativeRequestId: 'observed-request'}, policy = new Policy();
  policy.observations = [{encoded: encodePayload(input, PaperConfirmationInputV1Serde), input, result: {Ok: {kind: 'undoReplayKey'}}, origin: {...origin}}]; policy.lastOrigin = origin;
  const changed: Input = {kind: 'undoReplayKey', existingBatchId: null, requestedBatchId: 'changed-batch', paper: false}; let rejected: unknown;
  try {policy.decide(changed);} catch (cause) {rejected = cause;}
  assert.ok(rejected instanceof Flow && rejected.kind === 'fail', 'changed rule source'); const error = rejected.failure.error; assert.ok(error instanceof AiError && error.kind === 'NativeWorkflow'); const detail = error.detail; assert.ok(detail !== undefined && typeof detail === 'object' && 'failure' in detail && detail.failure instanceof NativeHostError); assert.equal(detail.failure.code, 'plugin_host_source_changed'); assert.equal(detail.failure.requestId, 'observed-request');
  policy.completeModule(); assert.equal(policy.observations.length, 0); assert.equal(policy.lastOrigin, null);
});
