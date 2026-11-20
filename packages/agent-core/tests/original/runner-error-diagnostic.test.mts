import {isJsonObject as isOriginalJsonObject} from '@research-assistant/workbench-backend-sdk/json-wire';
// Full original runner/error/diagnostic/tests.rs, c54f796; retain original bounded/privacy assertions.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {decodeJsonValue, encodeCanonicalJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {ToolOutcomeDiagnostic} from '../../src/runner/error.mts';
import {utf8Length} from '../../src/primitives.mts';
import {uuid} from './projection-fixture.mts';
type Value = {[key: string]: JsonValue};
const opaque = ['callId', 'targetRequestId', 'callRequestId', 'journalRequestId'] as const;
const displayed = (value: ToolOutcomeDiagnostic): Value => {const result = decodeJsonValue(new TextEncoder().encode(value.toString())); assert.ok(isOriginalJsonObject(result)); return result;};
function diagnostic(): Value {
  return {code: 'TEXT_PATCH_JOURNAL_UNCONFIRMED', phase: 'target-terminal', safeCause: 'journal_sql_failed', conversationId: uuid(1), requestId: uuid(2), callId: 'provider-call',
    callRequestId: `${uuid(2)}:provider-call`, targetRequestId: `${uuid(2)}:provider-call:file:0`, journalRequestId: `${uuid(2)}:provider-call:file:0`, sqliteCode: 'ConstraintViolation', sqliteExtendedCode: 1811n};
}
test('closed_diagnostic_preserves_only_known_identity_and_safe_driver_evidence', () => {
  const value = diagnostic(), decoded = ToolOutcomeDiagnostic.tryFromValue(value); assert.deepEqual(decoded.toValue(), value); assert.deepEqual(displayed(decoded), value);
  const compile = {code: 'WORKSPACE_COMPILE_CLEANUP_REQUIRED', phase: 'compile-output-cleanup', safeCause: 'ephemeral_output_cleanup_unconfirmed',
    conversationId: uuid(1), requestId: uuid(0xabcd).toUpperCase(), turnId: uuid(3), contextSnapshotId: uuid(4), manuscriptId: uuid(5), leaseId: uuid(6), resultId: uuid(7)};
  const canonical = ToolOutcomeDiagnostic.tryFromValue(compile).toValue(); assert.ok(isOriginalJsonObject(canonical));
  assert.equal(canonical.requestId, uuid(0xabcd)); assert.equal(Object.hasOwn(canonical, 'epoch'), false); assert.equal(Object.hasOwn(canonical, 'sqlFence'), false);
});
test('sql_operation_identity_is_preserved_and_must_not_be_nil', () => {
  const value = {...diagnostic(), operationId: uuid(9)}; assert.deepEqual(ToolOutcomeDiagnostic.tryFromValue(value).toValue(), value);
  assert.throws(() => ToolOutcomeDiagnostic.tryFromValue({...value, operationId: uuid(0)}));
});
test('child_archive_intent_requires_version_operation_and_bounded_watermark_together', () => {
  const base: Value = {code: 'CHILD_CLEANUP_UNCONFIRMED', phase: 'child-cleanup', safeCause: 'child_archive_unconfirmed', requestId: uuid(1), resultId: uuid(2),
    childArchiveIntentVersion: 1n, childArchiveOperationId: uuid(3), childArchiveExpectedWatermark: 0n};
  const value = ToolOutcomeDiagnostic.tryFromValue(base); assert.deepEqual(value.toValue(), base); assert.deepEqual(displayed(value), base);
  for (const key of ['childArchiveIntentVersion', 'childArchiveOperationId', 'childArchiveExpectedWatermark', 'requestId', 'resultId']) {
    const partial = {...base}; delete partial[key]; assert.throws(() => ToolOutcomeDiagnostic.tryFromValue(partial));
  }
  for (const [key, bad] of [['childArchiveIntentVersion', 2n], ['childArchiveOperationId', uuid(0)], ['childArchiveExpectedWatermark', 9_007_199_254_740_992n]] as const) assert.throws(() => ToolOutcomeDiagnostic.tryFromValue({...base, [key]: bad}));
});
test('child_tracking_preserves_separate_parent_and_child_identity', () => {
  const value: Value = {code: 'CHILD_TRACKING_UNCONFIRMED', phase: 'child-tracking', safeCause: 'child_cancellation_unconfirmed', conversationId: uuid(1), turnId: uuid(2), contextSnapshotId: uuid(3),
    requestId: uuid(4), childConversationId: uuid(5), childTurnId: uuid(6), childContextSnapshotId: uuid(7)};
  const decoded = ToolOutcomeDiagnostic.tryFromValue(value); assert.deepEqual(decoded.toValue(), value); assert.deepEqual(displayed(decoded), value);
  for (const key of ['childConversationId', 'childTurnId', 'childContextSnapshotId']) assert.throws(() => ToolOutcomeDiagnostic.tryFromValue({...value, [key]: uuid(0)}));
});
test('missing_fields_and_explicit_nulls_never_create_unknown_identity_facts', () => {
  const base = {code: 'TEXT_PATCH_JOURNAL_UNCONFIRMED', phase: 'target-query', safeCause: 'target_receipt_unavailable'};
  assert.deepEqual(ToolOutcomeDiagnostic.tryFromValue(base).toValue(), base);
  const value = {...base, conversationId: null, callId: null, sqliteCode: null, sqliteExtendedCode: null}; assert.deepEqual(ToolOutcomeDiagnostic.tryFromValue(value).toValue(), value);
});
test('unsafe_additional_fields_and_identifiers_cannot_enter_the_error_payload', () => {
  for (const key of ['raw', 'body', 'sql', 'message', 'providerResponse', 'authorization', 'epoch', 'sqlFence', 'path']) assert.throws(() => ToolOutcomeDiagnostic.tryFromValue({...diagnostic(), [key]: 'private body'}));
  for (const key of ['code', 'phase', 'safeCause', 'sqliteCode', 'callId', 'callRequestId', 'targetRequestId', 'journalRequestId']) {
    for (const invalid of ['', 'private body', 'Authorization: Bearer secret', '{"body":"private"}', 'line\nprivate', '中文']) assert.throws(() => ToolOutcomeDiagnostic.tryFromValue({...diagnostic(), [key]: invalid}));
  }
  for (const key of ['conversationId', 'requestId', 'turnId', 'contextSnapshotId', 'manuscriptId', 'leaseId', 'resultId']) {
    for (const invalid of ['private body', uuid(0), 5n]) assert.throws(() => ToolOutcomeDiagnostic.tryFromValue({...diagnostic(), [key]: invalid}));
  }
  for (const invalid of [-1n, 2147483648n, 0.5, '1811']) assert.throws(() => ToolOutcomeDiagnostic.tryFromValue({...diagnostic(), sqliteExtendedCode: invalid}));
});
test('individual_and_total_byte_limits_allow_original_scoped_call_keys', () => {
  assert.doesNotThrow(() => ToolOutcomeDiagnostic.tryFromValue({...diagnostic(), targetRequestId: `${uuid(2)}:${'c'.repeat(512)}:file:127`}));
  for (const key of opaque) assert.throws(() => ToolOutcomeDiagnostic.tryFromValue({...diagnostic(), [key]: 'a'.repeat(1025)}));
  for (const key of ['code', 'phase', 'safeCause', 'sqliteCode']) assert.throws(() => ToolOutcomeDiagnostic.tryFromValue({...diagnostic(), [key]: 'a'.repeat(102)}));
  const value = diagnostic(); for (const key of opaque) value[key] = 'a'.repeat(1024);
  assert.ok(encodeCanonicalJsonValue(value).length < 8192); assert.doesNotThrow(() => ToolOutcomeDiagnostic.tryFromValue(value));
  assert.throws(() => ToolOutcomeDiagnostic.tryFromValue({...diagnostic(), callId: '\0'.repeat(1024)}));
});
function longestRequiredFields(): Value {
  return {code: 'c'.repeat(101), phase: 'p'.repeat(101), safeCause: 's'.repeat(101), conversationId: uuid(1), requestId: uuid(2), turnId: uuid(3), contextSnapshotId: uuid(4),
    manuscriptId: uuid(5), leaseId: uuid(6), resultId: uuid(7), sqliteCode: 'q'.repeat(101), sqliteExtendedCode: 2147483647n};
}
test('display_keeps_every_required_fact_and_marks_whole_identifiers_omitted', () => {
  const required = longestRequiredFields(), full = {...required}; for (const key of opaque) full[key] = 'a'.repeat(1024);
  const diagnostic = ToolOutcomeDiagnostic.tryFromValue(full); assert.deepEqual(diagnostic.toValue(), full); assert.ok(utf8Length(diagnostic.toString()) <= 1024n - utf8Length('tool_outcome_unknown: '));
  const summary = displayed(diagnostic); for (const [key, original] of Object.entries(required)) assert.deepEqual(summary[key], original);
  assert.equal(summary.identifiersOmitted, true); for (const key of opaque) assert.equal(Object.hasOwn(summary, key), false);
  assert.equal(Object.keys(summary).length, Object.keys(required).length + 1);
});
test('display_reserves_the_marker_and_prioritizes_original_whole_call_identity', () => {
  const full = longestRequiredFields(); for (const key of opaque) full[key] = key + 'a'.repeat(60);
  const diagnostic = ToolOutcomeDiagnostic.tryFromValue(full), summary = displayed(diagnostic); assert.equal(summary.callId, full.callId); assert.equal(summary.identifiersOmitted, true);
  for (const key of opaque.slice(1)) assert.equal(Object.hasOwn(summary, key), false); assert.deepEqual(diagnostic.toValue(), full);
});
