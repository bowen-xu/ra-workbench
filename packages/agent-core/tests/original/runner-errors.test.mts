import {isJsonObject as isOriginalJsonObject} from '@research-assistant/workbench-backend-sdk/json-wire';
// Original runner/error.rs two inline assertions, c54f796; not executed during source transfer.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ModelError} from '../../src/model/types.mts';
import {RunError} from '../../src/runner/error.mts';
import {uuid} from './projection-fixture.mts';
test('accounting_persistence_failure_is_a_recovery_barrier', () => {
  const error = RunError.fromModel(new ModelError('Persistence')); assert.ok(error.isEventSink()); assert.equal(error.failureCategory(), 'persistence');
  const unavailable = RunError.fromModel(new ModelError('Unavailable')); assert.equal(unavailable.code, 'Model'); assert.equal(unavailable.modelError?.code, 'Unavailable');
});
test('accounting_diagnostic_retains_safe_storage_evidence_at_the_barrier', () => {
  const id = uuid(1), error = RunError.fromModel(new ModelError('PersistenceDiagnostic', {conversation_id: id, phase: 'commit', safe_cause: 'sql_commit_outcome_unknown', sqlite_extended_code: 787}));
  assert.ok(error.isEventSink()); assert.equal(error.code, 'EventSinkDiagnostic'); const value = error.diagnostic?.toValue();
  assert.ok(value !== undefined && isOriginalJsonObject(value));
  assert.equal(value.conversationId, id); assert.equal(value.phase, 'commit'); assert.equal(value.sqliteExtendedCode, 787n); assert.equal(value.safeCause, 'sql_commit_outcome_unknown');
});
