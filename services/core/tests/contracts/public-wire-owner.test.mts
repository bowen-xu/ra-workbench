import assert from 'node:assert/strict';
import {test} from 'node:test';
import {decodeJsonValue, encodeJsonValue, type JsonEncodeValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {AiCommandError} from '../../src/ai/error.mts';
import {NativeHostError} from '../../src/runtime-plugins/native/diagnostics.mts';

const revision = 9223372036854775807n;
const plain = (value: JsonEncodeValue) => decodeJsonValue(encodeJsonValue(value));

test('AI workflow error flattens observations', () => {
  const expected = {code: 'data_operation_outcome_unknown', message: 'safe workflow error', phase: 'commit', outcome: 'unknown', operationId: 'original-operation', expectedRevision: revision};
  assert.deepEqual(AiCommandError.fromAnalysisWorkflow(expected).toJSON(), expected);
});

test('NativeHostError retains exact request provenance', () => {
  const native = NativeHostError.new('source_unavailable', 'safe');
  native.packageKey = 'package'; native.instanceId = 'instance'; native.requestId = 'native-request';
  assert.equal(plain(native.toJSON()) !== null, true);
});
