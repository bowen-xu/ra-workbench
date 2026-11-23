// Original writing_submission/diagnostics.rs Serialize and WritingFailure<E> flatten contract.
import assert from 'node:assert/strict';
import test from 'node:test';
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import {decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {WritingFailure,WritingPreparationDiagnosticSerde,WritingSourceDiagnosticSerde,type WritingSourceDiagnostic} from '../../src/agent/writing-submission/diagnostics.mts';
const id = '356c2e21-5c47-4c7c-985c-801068dc8cb4';
test('the original native rejection string is serialized and the absent Option is omitted', () => {
  const source: WritingSourceDiagnostic = {kind:'native',packageKey:'package',instanceId:'instance',requestId:id,rejection:'budget'};
  assert.deepEqual(decodeJsonValue(WritingSourceDiagnosticSerde.encode(source)), {kind:'native',packageKey:'package',instanceId:'instance',requestId:id,rejection:'budget'});
  assert.deepEqual(decodeJsonValue(WritingSourceDiagnosticSerde.encode({...source,rejection:null})), {kind:'native',packageKey:'package',instanceId:'instance',requestId:id});
  assert.deepEqual(decodeJsonValue(WritingSourceDiagnosticSerde.encode({kind:'unavailable'})), {kind:'unavailable'});
  assert.throws(() => WritingSourceDiagnosticSerde.decode(Buffer.from('{"kind":"unavailable"}')), {name:'SerdeError'});
  assert.throws(() => WritingPreparationDiagnosticSerde.decode(Buffer.from('{}')), {name:'SerdeError'});
});
test('WritingFailure preserves the complete concrete error and large integer while adding source provenance', () => {
  const error = defineSerde<bigint>({kind:'custom',read(){throw new Error('serialize-only fixture');},write(value){return {code:'conflict',reason:{revision:value as bigint},untouched:'retained'};}});
  const failure = new WritingFailure(9223372036854775807n,{kind:'unavailable'},id,id,id,id);
  assert.deepEqual(failure.toValue(error,WritingPreparationDiagnosticSerde), {code:'conflict',reason:{revision:9223372036854775807n},untouched:'retained',writingSource:{conversationId:id,manuscriptId:id,operationId:id,inputId:id,source:{kind:'unavailable'}}});
  const scalar = new WritingFailure('invalid',{kind:'unavailable'},id,id,id,id);
  assert.throws(() => scalar.toValue(defineSerde<string>({kind:'string'}),WritingPreparationDiagnosticSerde), /queued preparation errors are objects/u);
});
