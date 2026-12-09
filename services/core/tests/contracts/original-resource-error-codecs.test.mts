import {test} from 'node:test';
import assert from 'node:assert/strict';
import {decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {SafeDatabaseError} from '../../src/runtime-plugins/native/safe-database-error.mts';
import {LifecycleFailureSerde} from '../../src/runtime-plugins/literature-lifecycle/outcome.wire.mts';

const diagnostic = {code: 'storage_error', phase: 'write', safeCause: 'sqlite_operation_failed'};
const safe = () => SafeDatabaseError.sql('write', new Error('private synthetic SQL and binding'));
test('original lifecycle error codec preserves settlement and omits private physical causes', () => {
  const error = {phase: 'transaction', problem: {kind: 'database' as const, diagnostic: safe()}, outcome: {state: 'unknown' as const}, rollbackError: null as ReturnType<typeof safe> | null};
  assert.deepEqual(decodeJsonValue(LifecycleFailureSerde.encode(error)), {phase: 'transaction', problem: {kind: 'database', diagnostic}, outcome: {state: 'unknown'}});
  error.rollbackError = safe();
  assert.deepEqual(decodeJsonValue(LifecycleFailureSerde.encode(error)), {phase: 'transaction', problem: {kind: 'database', diagnostic}, outcome: {state: 'unknown'}, rollbackError: diagnostic});
});
