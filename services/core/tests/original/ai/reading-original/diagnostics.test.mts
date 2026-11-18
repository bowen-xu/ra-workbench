/** Both original paper_reading_shared_transport.rs error_tests, c54f796. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {RunError, ToolOutcomeDiagnostic} from '@research-assistant/agent-core/runner';
import {AiCommandError} from '../../../../src/ai/error.mts';
import {mapRunError} from '../../../../src/ai/paper-reading-shared-transport.mts';

test('detailed_unknown_survives_legacy_command_error_conversion', () => {
  const requestId = randomUUID(), detail = ToolOutcomeDiagnostic.tryFromValue({code: 'TEXT_PATCH_JOURNAL_UNCONFIRMED', requestId,
    phase: 'call-terminal', safeCause: 'journal_sql_failed', sqliteCode: 'ConstraintViolation', sqliteExtendedCode: 1811n});
  const error = AiCommandError.from(mapRunError(new RunError('ToolOutcomeUnknownDiagnostic', detail)));
  assert.equal(error.code(), 'tool_outcome_unknown');
  for (const expected of [requestId, 'TEXT_PATCH_JOURNAL_UNCONFIRMED', 'call-terminal', 'journal_sql_failed', '1811', '避免重复执行']) {
    assert.ok(error.message.includes(expected), expected);
  }
});
test('detailed_receipt_failure_survives_legacy_command_error_conversion', () => {
  const requestId = randomUUID(), detail = ToolOutcomeDiagnostic.tryFromValue({code: 'TOOL_RECEIPT_UNCONFIRMED', requestId,
    phase: 'result-ack', safeCause: 'owner_ack_failed'});
  const error = AiCommandError.from(mapRunError(new RunError('EventSinkDiagnostic', detail)));
  assert.equal(error.code(), 'tool_outcome_unknown'); assert.ok(error.message.includes(requestId));
  assert.ok(error.message.includes('owner_ack_failed'));
});
