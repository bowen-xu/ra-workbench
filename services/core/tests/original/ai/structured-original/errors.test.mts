/** Three original core/ai/error.rs inline cases, c54f796. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {AiError, AiCommandError} from '../../../../src/ai/error.mts';
import {NativeHostError} from '../../../../src/runtime-plugins/native/diagnostics.mts';
import {NativeProfile} from '../../../../src/runtime-plugins/native/profile.mts';
import {object} from './fixture.mts';

test('provider_failures_have_actionable_sanitized_messages', () => {
  for (const [code, fragment] of [['invalid_request', '模型 ID'], ['invalid_response', '无法解析'], ['temporary_unavailable', '稍后重试'], ['forbidden_tool_call', '禁止的工具调用']] as const) {
    const message = new AiError('Provider', code).userMessage(); assert.ok(message.includes(fragment)); assert.ok(!message.includes('http'));
  }
});
test('analysis_workflow_command_keeps_the_original_bounded_error_envelope', () => {
  const wire = {code: 'data_operation_outcome_unknown', message: 'Original safe cause', workflowId: 'workflow', analysisWorkflowOperation: 'startAttempt',
    analysisWorkflowPhase: 'commit', analysisWorkflowOutcome: 'unknown', nativeFailure: {kind: 'sourceDatabase', phase: 'commit', outcome: 'unknown',
      packageKey: 'selected-package', nativeRequestId: 'request', databaseError: {code: 'constraint', phase: 'commit'}}};
  const command = AiCommandError.fromAnalysisWorkflow(structuredClone(wire)); assert.equal(command.code(), 'data_operation_outcome_unknown');
  assert.equal(command.message, 'Original safe cause'); assert.deepEqual(command.toJSON(), wire);
  assert.equal(AiCommandError.fromAnalysisWorkflow({message: 'no code'}).code(), 'plugin_host_response_mismatch');
});
test('original_command_wire_keeps_two_fields_and_native_fault_keeps_actual_identity', () => {
  assert.deepEqual(AiCommandError.from(new AiError('InvalidInput', 'original')).toJSON(), {code: 'invalid_input', message: 'original'});
  const failure = NativeHostError.forProfile(NativeProfile.NoteTraceDecision, 'plugin_host_source_changed', 'Source changed').package('synthetic-package');
  failure.instanceId = 'synthetic-instance'; failure.requestId = 'synthetic-request';
  const error = AiCommandError.from(new AiError('NativeWorkflow', {code: 'native_workflow_failed', failure})); assert.equal(error.code(), 'plugin_host_source_changed');
  const wire = error.toJSON(), native = object(wire.nativeFailure); assert.equal(native.packageKey, 'synthetic-package');
  assert.equal(native.instanceId, 'synthetic-instance'); assert.equal(native.requestId, 'synthetic-request');
  assert.ok(typeof wire.message === 'string' && wire.message.includes('request=synthetic-request'));
});
