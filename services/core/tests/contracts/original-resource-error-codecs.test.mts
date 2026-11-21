import {test} from 'node:test';
import assert from 'node:assert/strict';
import {decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {SafeDatabaseError} from '../../src/runtime-plugins/native/safe-database-error.mts';
import {LifecycleFailure} from '../../src/runtime-plugins/literature-lifecycle/outcome.mts';
import {LifecycleFailureSerde} from '../../src/runtime-plugins/literature-lifecycle/outcome.wire.mts';
import {ReferenceFailure, ReferenceProgress} from '../../src/runtime-plugins/literature-reference-records/outcome.mts';
import {ReferenceFailureSerde} from '../../src/runtime-plugins/literature-reference-records/outcome.wire.mts';

const diagnostic = {code: 'storage_error', phase: 'write', safeCause: 'sqlite_operation_failed'};
const safe = () => SafeDatabaseError.sql('write', new Error('private synthetic SQL and binding'));
test('original lifecycle error codec preserves settlement and omits private physical causes', () => {
  const error = new LifecycleFailure('transaction', {kind: 'database', diagnostic: safe()}, {state: 'unknown'});
  assert.deepEqual(decodeJsonValue(LifecycleFailureSerde.encode(error)), {phase: 'transaction', problem: {kind: 'database', diagnostic}, outcome: {state: 'unknown'}});
  error.rollbackError = safe();
  assert.deepEqual(decodeJsonValue(LifecycleFailureSerde.encode(error)), {phase: 'transaction', problem: {kind: 'database', diagnostic}, outcome: {state: 'unknown'}, rollbackError: diagnostic});
});
test('original reference error codec flattens exact record identity and skips absent fields', () => {
  const progress = new ReferenceProgress('history'); progress.outcome = 'rolledBack'; progress.recordId = 'synthetic-record'; progress.currentRevision = 9223372036854775807n;
  const error = new ReferenceFailure(progress, {kind: 'database', diagnostic: safe()});
  assert.deepEqual(decodeJsonValue(ReferenceFailureSerde.encode(error)), {phase: 'history', outcome: 'rolledBack', recordId: 'synthetic-record', currentRevision: 9223372036854775807n, problem: {kind: 'database', diagnostic}});
});
