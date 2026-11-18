/** Original generic/default outcome binding and MatrixDiagnostic alias in diagnostics.rs/error.rs. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {StorageMutationDiagnosticSerde, StorageMutationOutcomeSerde, storageMutationDiagnosticSerde} from '../../src/runtime-plugins/native/storage-mutation.wire.mts';
import {SafeDatabaseError} from '../../src/runtime-plugins/native/safe-database-error.mts';
const base = {phase: 'commit', objectId: null, revision: null, databaseError: null, rollbackError: null};
test('default storage and matrix diagnostics use all original HBS settlement names', () => {
  for (const outcome of ['notStarted', 'rolledBack', 'committed', 'unknown'] as const) {
    assert.deepEqual(decodeJsonValue(StorageMutationDiagnosticSerde.encode({...base, outcome})), {phase: 'commit', outcome});
  }
});
test('concept algorithm instantiation retains statementFailed without extending the default outcome', () => {
  const algorithm = storageMutationDiagnosticSerde(StorageMutationOutcomeSerde);
  assert.deepEqual(decodeJsonValue(algorithm.encode({...base, outcome: 'statementFailed'})), {phase: 'commit', outcome: 'statementFailed'});
  assert.throws(() => StorageMutationDiagnosticSerde.decode(Buffer.from('{"phase":"commit","outcome":"statementFailed"}')));
  assert.throws(() => algorithm.decode(Buffer.from('{"phase":"commit","outcome":{"state":"completed"}}')));
});
test('generic storage diagnostic preserves full revision and safe rollback evidence', () => {
  const rollbackError = SafeDatabaseError.sql('rollback', new Error('synthetic private rollback text'));
  assert.deepEqual(decodeJsonValue(StorageMutationDiagnosticSerde.encode({...base, outcome: 'unknown', objectId: 'fixture', revision: 9223372036854775807n, rollbackError})),
    {phase: 'commit', outcome: 'unknown', objectId: 'fixture', revision: 9223372036854775807n,
      rollbackError: {code: 'storage_error', phase: 'rollback', safeCause: 'sqlite_operation_failed'}});
});
