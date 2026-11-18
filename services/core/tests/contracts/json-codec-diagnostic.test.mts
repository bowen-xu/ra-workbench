import assert from 'node:assert/strict';
import {test} from 'node:test';
import {decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import {undoJsonCodecFromError, UndoProblem, UndoProblemSerde} from '../../src/runtime-plugins/literature-duplicate-undo/outcome.mts';

function failure(operation: () => unknown): unknown {
  try {operation();} catch (error) {return error;}
  throw new Error('expected codec failure');
}

test('undo codec converts safe source locations to the original usize wire representation', () => {
  const error = failure(() => decodeJsonValue(Buffer.from('[true, @]')));
  assert.deepEqual(undoJsonCodecFromError(error), {category: 'syntax', line: 1n, column: 8n});
  const problem = UndoProblem.structureCodec('nalLoad', error);
  assert.equal(problem.code(), 'storage_error');
  assert.equal(Buffer.from(UndoProblemSerde.encode(problem)).toString(),
    '{"phase":"nalLoad","cause":{"kind":"structureCodec","diagnostic":{"category":"syntax","line":1,"column":8}}}');
});

test('binding diagnostics preserve the original phase and reason without rejected private fields', () => {
  const codec = defineSerde({kind: 'struct', denyUnknown: true, fields: {}});
  const error = failure(() => codec.decode(Buffer.from('{"private_field":"private_value"}')));
  const problem = UndoProblem.bindingCodec('preparation', 'snapshot_binding', error);
  assert.equal(problem.code(), 'plugin_host_response_mismatch');
  const encoded = Buffer.from(UndoProblemSerde.encode(problem)).toString();
  assert.equal(encoded,
    '{"phase":"preparation","cause":{"kind":"bindingCodec","diagnostic":{"reason":"snapshot_binding","codec":{"category":"data","line":1,"column":16}}}}');
  assert.doesNotMatch(encoded, /private_field|private_value/);
});

test('unexpected failures retain identity instead of acquiring invented JSON diagnostics', () => {
  const error = new Error('synthetic unknown failure');
  assert.throws(() => undoJsonCodecFromError(error), cause => cause === error);
});
