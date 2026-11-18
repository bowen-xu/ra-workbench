/** Derived from original #[serde(skip)] diagnostics and the four HbsOutcome names. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {HbsOutcomeSerde} from '../../src/hbs-storage/boundary.wire.mts';
import {PluginDataErrorSerde} from '../../src/data-interface/plugin-resources.wire.mts';
import {SafeDatabaseErrorSerde} from '../../src/runtime-plugins/native/safe-database-error.wire.mts';
import {SafeDatabaseError} from '../../src/runtime-plugins/native/safe-database-error.mts';

test('original settlement outcomes retain all four exact wire names', () => {
  for (const name of ['notStarted', 'rolledBack', 'committed', 'unknown'] as const) {
    assert.equal(decodeJsonValue(HbsOutcomeSerde.encode(name)), name);
  }
});

test('database diagnostic retains safe SQLite identity and skips private original text', () => {
  const cause = Object.assign(new Error('synthetic private trigger text'), {errno: 2067});
  const error = SafeDatabaseError.sql('commit', cause);
  const actual = decodeJsonValue(SafeDatabaseErrorSerde.encode(error));
  assert.deepEqual(actual, {code: 'storage_error', phase: 'commit', safeCause: 'sqlite_operation_failed',
    sqliteCode: 'ConstraintViolation', sqliteExtendedCode: 2067n});
  assert.equal(new TextDecoder().decode(SafeDatabaseErrorSerde.encode(error)).includes(cause.message), false);
  assert.deepEqual(decodeJsonValue(SafeDatabaseErrorSerde.encode(SafeDatabaseError.invariant('closed', 'read'))),
    {code: 'closed', phase: 'read', safeCause: 'closed'});
});

test('plugin diagnostic never reads the skipped private owner or emits absent option fields', () => {
  const value = {code: 'storage_error', message: 'safe message', packageKey: 'fixture@1', resourceId: 'read',
    resourceVersion: 1, phase: 'query', safeCause: 'sqlite_operation_failed',
    sqliteCode: undefined, sqliteExtendedCode: undefined};
  Object.defineProperty(value, 'originalSqlFailure', {get() {throw new Error('private field was inspected');}});
  const base = {code: value.code, message: value.message, packageKey: value.packageKey,
    resourceId: value.resourceId, resourceVersion: 1n, phase: value.phase, safeCause: value.safeCause};
  assert.deepEqual(decodeJsonValue(PluginDataErrorSerde.encode(value)), base);
  assert.deepEqual(decodeJsonValue(PluginDataErrorSerde.encode({...value, sqliteCode: 'DatabaseBusy', sqliteExtendedCode: 5})),
    {...base, sqliteCode: 'DatabaseBusy', sqliteExtendedCode: 5n});
});
