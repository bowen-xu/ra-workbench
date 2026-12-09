import {test} from 'node:test';
import assert from 'node:assert/strict';
import {decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {NativeHostError, NativeHostErrorSerde} from '../native/diagnostics.mts';
import {NativeProfile} from '../native/profile.mts';
import {traceError} from './service-error.mts';

test('Trace error factory retains the original Native error identity and literature profile', () => {
  const error = traceError('synthetic_trace_error', 'safe original cause').package('synthetic-package');
  assert.ok(error instanceof NativeHostError);
  assert.equal(error.pluginId, NativeProfile.pluginId(NativeProfile.SourceTrace));
  assert.equal(error.toString(), 'synthetic_trace_error: safe original cause');
  assert.equal(error.packageKey, 'synthetic-package');
});

test('Native error public serialization preserves optional omission and original i32 and i64 tags', () => {
  const error = traceError('synthetic_trace_error', 'safe cause');
  error.exitCode = -2147483648; error.signal = 2147483647;
  assert.equal(error.toJSON().exitCode, -2147483648);
  assert.equal(error.toJSON().signal, 2147483647);
  assert.doesNotThrow(() => JSON.stringify(error));
  error.currentRevision = 9223372036854775807n;
  error.paperConfirmation = {phase: 'execution', outcome: 'rolledBack', objectId: null,
    revision: -9223372036854775808n, databaseError: null, rollbackError: null};
  assert.deepEqual(decodeJsonValue(NativeHostErrorSerde.encode(error)), {
    code: 'synthetic_trace_error', message: 'safe cause', pluginId: NativeProfile.pluginId(NativeProfile.SourceTrace),
    exitCode: -2147483648n, signal: 2147483647n, currentRevision: 9223372036854775807n,
    paperConfirmation: {phase: 'execution', outcome: 'rolledBack', revision: -9223372036854775808n},
  });
  assert.equal('decode' in NativeHostErrorSerde, false);
  error.exitCode = 2147483648;
  assert.throws(() => NativeHostErrorSerde.encode(error), /invalid native diagnostic exitCode/u);
});

test('Native serialize-only producer refuses objects outside its original error owner', () => {
  assert.throws(() => NativeHostErrorSerde.encode({code: 'synthetic', message: 'safe', pluginId: NativeProfile.pluginId(NativeProfile.SourceTrace)}), /original NativeHostError owner/u);
});
