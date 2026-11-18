// Full five pure originals from text_tools/patch_diagnostic/tests.rs, c54f796.
import {expect, it} from 'vitest';
import type {SubmissionRecord} from '@research-assistant/agent-core/submission';
import type {TargetResult} from '@research-assistant/agent-core/text-patch/backend';
import type {RunError} from '@research-assistant/agent-core/runner';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {callDiagnostic, unavailableReceipt} from '../../../../src/agent/text-tools/patch-journal.mts';
import {detailError, outcomeError, queryDetail} from '../../../../src/agent/text-tools/patch-diagnostic.mts';
import {field, jsonText, requireObject} from '../../../../src/agent/text-tools/json.mts';
function record(): SubmissionRecord {return {conversation_id: '00000000-0000-4000-8000-000000000001', request_id: '00000000-0000-4000-8000-000000000002', turn_id: '00000000-0000-4000-8000-000000000003', context_snapshot_id: '00000000-0000-4000-8000-000000000004', input: {remoteCompactionV2: null, text: 'private-patch-body', userInput: [], skillInstructions: [], model: {providerId: 'synthetic', modelId: 'synthetic', revision: null}, reasoningEffort: null, serviceTier: null, context: [], instructions: [], instructionConfigs: [], skills: []}};}
function detail(saved: SubmissionRecord): JsonValue {return callDiagnostic(saved, `${saved.request_id}:native-call`, 'call-terminal', Object.assign(new Error('private-sql-message'), {errno: 1811}));}
function structured(error: RunError): JsonValue {expect(error.code).toBe('ToolOutcomeUnknownDiagnostic'); if (error.diagnostic === null || error.diagnostic === undefined) throw new Error('safe native diagnostic must remain structured'); return error.diagnostic.toValue();}
it('known_sql_metadata_crosses_unknown_error_without_copying_patch_or_diff_payloads', () => {
  const saved = record(), value = {status: 'unknown', storageFailure: detail(saved), targets: [], fileDiffs: [{content: 'private-file-diff'}], patch: 'private-patch-body'}, result = structured(outcomeError(saved, value, []));
  expect(field(result, 'code')).toBe('TEXT_PATCH_JOURNAL_UNCONFIRMED'); expect(field(result, 'requestId')).toBe(saved.request_id); expect(field(result, 'turnId')).toBe(saved.turn_id); expect(field(result, 'contextSnapshotId')).toBe(saved.context_snapshot_id);
  expect(field(result, 'phase')).toBe('call-terminal'); expect(field(result, 'sqliteCode')).toBe('ConstraintViolation'); expect(field(result, 'sqliteExtendedCode')).toBe(1811n);
  expect(jsonText(result)).not.toContain('private-'); expect(field(result, 'epoch')).toBeUndefined(); expect(field(result, 'sqlFence')).toBeUndefined();
});
it('unsafe_provider_call_identifiers_do_not_discard_known_scope_or_sql_cause', () => {
  const saved = record(), value = requireObject(detail(saved));
  for (const key of ['callId', 'callRequestId', 'targetRequestId', 'journalRequestId']) value[key] = 'unsafe provider\nprivate-body';
  const result = structured(detailError(saved, value)); for (const key of ['callId', 'callRequestId', 'targetRequestId', 'journalRequestId']) expect(field(result, key)).toBeUndefined();
  expect(field(result, 'conversationId')).toBe(saved.conversation_id); expect(field(result, 'requestId')).toBe(saved.request_id); expect(field(result, 'sqliteExtendedCode')).toBe(1811n); expect(jsonText(result)).not.toContain('private-body');
});
it('absent_foreign_or_nonproducer_metadata_preserves_the_compatible_unit_unknown', () => {
  const saved = record(), original = requireObject(detail(saved)), foreign = {...original, requestId: '00000000-0000-4000-8000-000000000005'}, extra = {...original, rawSql: 'private-sql-message'}, cause = {...original, safeCause: 'unowned_cause'};
  for (const value of [null, foreign, extra, cause]) expect(detailError(saved, value).code).toBe('ToolOutcomeUnknown');
  expect(outcomeError(saved, {targets: [], body: 'private-patch-body'}, []).code).toBe('ToolOutcomeUnknown');
});
it('only_owned_unknown_target_diagnostics_are_lifted_from_target_results', () => {
  const saved = record(), target: TargetResult = {path: 'source://synthetic', name: null, status: 'unknown', message: jsonText(detail(saved)), changeId: null, generation: null};
  expect(field(structured(outcomeError(saved, {}, [target])), 'sqliteExtendedCode')).toBe(1811n);
  expect(outcomeError(saved, {}, [{...target, status: 'applied'}]).code).toBe('ToolOutcomeUnknown');
  expect(outcomeError(saved, {}, [{...target, message: 'private-sql-message'}]).code).toBe('ToolOutcomeUnknown');
});
it('structured_query_keeps_only_the_matching_original_producer_phase_and_cause', () => {
  const saved = record(), key = `${saved.request_id}:native-call:file:0`, value = {...requireObject(detail(saved)), code: 'TEXT_PATCH_EFFECT_UNCONFIRMED', phase: 'structured-query', safeCause: 'structured_effect_unconfirmed', targetRequestId: key};
  const retained = unavailableReceipt(saved, key, jsonText(value)); expect(field(retained, 'phase')).toBe('structured-query'); expect(field(retained, 'sqliteExtendedCode')).toBe(1811n);
  expect(queryDetail(saved, 'foreign-target', value)).toBeNull();
  expect(queryDetail(saved, key, {...value, targetRequestId: 'foreign-target', journalRequestId: key})).toBeNull();
  expect(queryDetail(saved, key, {...value, phase: 'call-terminal'})).toBeNull();
  expect(queryDetail(saved, key, {...value, safeCause: 'journal_sql_failed'})).toBeNull();
});
