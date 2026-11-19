import assert from 'node:assert/strict';
import {test} from 'node:test';
import {PluginDataError} from '../../src/data-interface/plugin-resources.mts';
import {OriginalSqlFailure} from '../../src/data-interface/original-sql-failure.mts';
import {NativeHostError, NativeHostErrorSerde} from '../../src/runtime-plugins/native/diagnostics.mts';
import {SafeDatabaseError} from '../../src/runtime-plugins/native/safe-database-error.mts';

test('ordinary PluginDataError JSON remains compatible with existing JSON.stringify callers', () => {
  const error = new PluginDataError('fixture', 'safe error', 'package', 'resource', 1, 'read');
  error.sqliteCode = 'SQLITE_AUTH'; error.sqliteExtendedCode = 23;
  const body = JSON.stringify(error.toJSON()); assert.equal(body.includes('"resourceVersion":1'), true);
  assert.equal(body.includes('"sqliteExtendedCode":23'), true);
});

test('Native typed Serialize boundary owns integer encoding while retaining the actual private data-error instance', () => {
  const data = new PluginDataError('fixture', 'safe error', 'package', 'resource', 1, 'execute');
  data.sqliteExtendedCode = 1811; data.originalSqlFailure = OriginalSqlFailure.capture(new Error('PRIVATE_SYNTHETIC_SQL'));
  const error = NativeHostError.new('storage_error', 'safe message'); error.dataError = data;
  const body = new TextDecoder().decode(NativeHostErrorSerde.encode(error));
  assert.equal(error.dataError, data); assert.equal(error.dataError.originalSqlFailure, data.originalSqlFailure);
  assert.equal(body.includes('"resourceVersion":1,'), true); assert.equal(body.includes('"resourceVersion":1.0'), false);
  assert.equal(body.includes('"sqliteExtendedCode":1811'), true); assert.equal(body.includes('"sqliteExtendedCode":1811.0'), false);
  assert.equal(body.includes('PRIVATE_SYNTHETIC_SQL'), false); assert.equal(body.includes('originalSqlFailure'), false);
  data.safeCause = 'SQLITE_BUSY'; assert.equal(new TextDecoder().decode(NativeHostErrorSerde.encode(error)).includes('SQLITE_BUSY'), true);
  assert.doesNotThrow(() => JSON.stringify(error));
});

test('Native data diagnostics omit absent optional codes through their existing schema', () => {
  const error = NativeHostError.new('storage_error', 'safe message');
  error.dataError = new PluginDataError('fixture', 'safe error', 'package', 'resource', 1, 'read');
  const body = new TextDecoder().decode(NativeHostErrorSerde.encode(error));
  assert.equal(body.includes('sqliteCode'), false); assert.equal(body.includes('sqliteExtendedCode'), false);
});

test('Native Serialize-only entry requires its original owner and preserves i32 integer limits', () => {
  assert.throws(() => NativeHostErrorSerde.encode({code: 'synthetic'}), TypeError);
  for (const value of [-2147483648, 2147483647]) {
    const error = NativeHostError.new('synthetic', 'safe'); error.exitCode = value; error.signal = value;
    const body = new TextDecoder().decode(NativeHostErrorSerde.encode(error));
    assert.equal(body.includes(`"exitCode":${value},`), true); assert.equal(body.includes(`${value}.0`), false);
  }
  const error = NativeHostError.new('synthetic', 'safe'); error.exitCode = 2147483648;
  assert.throws(() => NativeHostErrorSerde.encode(error), TypeError);
});

test('Native generic diagnostic options retain their original omission and revision validation', () => {
  const error = NativeHostError.new('synthetic', 'safe');
  error.relations = {phase: 'synthetic', outcome: 'unknown', objectId: null, revision: null, databaseError: null, rollbackError: null};
  const body = new TextDecoder().decode(NativeHostErrorSerde.encode(error));
  assert.equal(body.includes('"relations":{"phase":"synthetic","outcome":"unknown"}'), true);
  error.relations = {...error.relations, revision: 9223372036854775808n};
  assert.throws(() => NativeHostErrorSerde.encode(error), TypeError);
});

test('Native-owned direct and generic safe database fields use their existing integer schema', () => {
  const error = NativeHostError.new('storage_error', 'safe message');
  const cause = Object.assign(new Error('PRIVATE_SYNTHETIC_SQL'), {errno: 23});
  const diagnostic = SafeDatabaseError.sql('synthetic', cause);
  for (const key of ['saveDatabaseError', 'saveRollbackError', 'queryDatabaseError', 'queryRollbackError', 'bootstrapRollbackError', 'annotationRollbackError', 'mutationRollbackError', 'duplicateDatabaseError'] as const) error[key] = diagnostic;
  error.relations = {phase: 'synthetic', outcome: 'unknown', objectId: null, revision: null, databaseError: diagnostic, rollbackError: diagnostic};
  const body = new TextDecoder().decode(NativeHostErrorSerde.encode(error));
  assert.equal((body.match(/"sqliteExtendedCode":23/g) ?? []).length, 10);
  assert.equal(body.includes('"sqliteExtendedCode":23.0'), false); assert.equal(body.includes('PRIVATE_SYNTHETIC_SQL'), false);
  assert.equal(error.saveDatabaseError, diagnostic); assert.doesNotThrow(() => JSON.stringify(error));
});
