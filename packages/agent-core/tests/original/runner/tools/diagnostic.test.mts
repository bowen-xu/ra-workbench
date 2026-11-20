import {isJsonObject as isOriginalJsonObject} from '@research-assistant/workbench-backend-sdk/json-wire';
// Original runner/tools/diagnostic_tests.rs assertions, Workbench c54f796.
import assert from 'node:assert/strict'; import {test} from 'node:test';
import {RunError, ToolOutcomeDiagnostic} from '@research-assistant/agent-core/runner';
import {failurePriority, rejectedCall} from '../../../../src/runner/tools.mts';
import type {ModelRequest, ToolCallIntent} from '@research-assistant/agent-core/model';
import {decodeJsonValue, encodeCanonicalJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {uuid} from '../fixture.mts';
import {diagnosticIdentifier} from '../../../../src/runner/tools.mts';
test('diagnostic_identifiers_are_bounded_and_do_not_embed_arbitrary_text', () => {
  assert.equal(diagnosticIdentifier('research_read_file'), 'research_read_file');
  for (const value of ['private body\nsecret', '{"body":"secret"}', 'a'.repeat(129), '']) assert.equal(diagnosticIdentifier(value), '<invalid identifier>');
});
test('rejection_reports_exact_qualified_identity_without_exposing_unsafe_names', () => {
  const request: ModelRequest = {requestId: uuid(1), model: {providerId: 'provider', modelId: 'model', revision: null},
    messages: [{kind: 'user', content: [{kind: 'text', text: 'input'}], sourceItemId: null}],
    tools: [{namespace: 'source_a', name: 'read', description: 'read', parameters: {}}], maxOutputTokens: 10, parallelToolCalls: false, reasoningEffort: null, capturedHistory: null};
  const call: ToolCallIntent = {callId: 'call', namespace: 'source_b', name: 'read', rawArgumentsJson: '{}'};
  function diagnostic(call: ToolCallIntent) {
    const error = rejectedCall(call, request, 'rejected', 0n); if (error.code !== 'ToolRejectionDiagnostic' || error.detail === undefined) throw new Error('diagnostic');
    const value = decodeJsonValue(new TextEncoder().encode(error.detail)); if (!isOriginalJsonObject(value)) throw new Error('object diagnostic'); return value;
  }
  assert.equal(diagnostic(call).advertised, false); assert.equal(diagnostic(call).toolNamespace, 'source_b');
  assert.equal(diagnostic({...call, namespace: 'source_a'}).advertised, true);
  const privateValue = diagnostic({...call, namespace: 'private\nsecret'}); assert.equal(privateValue.toolNamespace, '<invalid identifier>'); assert.equal(new TextDecoder().decode(encodeCanonicalJsonValue(privateValue)).includes('secret'), false);
  const flat = diagnostic({...call, namespace: null}); assert.equal(flat.advertised, false); assert.equal(flat.toolNamespace, undefined);
});
test('detailed_unknown_retains_the_original_recovery_priority', () => {
  const value = ToolOutcomeDiagnostic.tryFromValue({code: 'TEXT_PATCH_JOURNAL_UNCONFIRMED', phase: 'target-terminal', safeCause: 'journal_sql_failed'});
  const detailed = new RunError('ToolOutcomeUnknownDiagnostic', value), receipt = new RunError('EventSinkDiagnostic', value);
  assert.ok(failurePriority(detailed) > failurePriority(new RunError('ToolOutcomeUnknown'))); assert.ok(failurePriority(detailed) > failurePriority(new RunError('ToolUnavailable')));
  assert.ok(failurePriority(detailed) < failurePriority(new RunError('EventSink'))); assert.ok(failurePriority(receipt) > failurePriority(detailed));
  assert.equal(receipt.isEventSink(), true); assert.equal(receipt.failureCategory(), 'persistence');
  assert.equal(detailed.failureCategory(), new RunError('ToolOutcomeUnknown').failureCategory()); assert.equal(new RunError('ToolOutcomeUnknown').message, 'tool_outcome_unknown: tool execution outcome requires recovery');
});
