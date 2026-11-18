// Original responses_continuation/inheritance.rs inline test, complete legacy/alias fixture.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {ModelIdentitySerde} from '@research-assistant/agent-core/protocol';
import {writeShape} from '@research-assistant/workbench-backend-sdk/serde';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {ResponsesContinuation} from '../../../../src/agent/model/responses-continuation.mts';
import {account,model,mutable,record,array,wire,parse} from './fixture.mts';

test('legacy_checkpoint_upgrades_and_inheritance_requires_complete_alias_pairs',()=>{
  const scope=randomUUID(),identity=model();
  const call={type:'function_call',call_id:'native',name:'read',arguments:'{}'},
    result={type:'function_call_output',call_id:'native',output:'evidence'};
  const serializedModel=writeShape(ModelIdentitySerde.shape,identity) as JsonValue;
  const raw={schema_version:1n,scope_id:scope,model:serializedModel,credential_scope:account,
    checkpoint:{request_id:randomUUID(),actual_model:mutable(serializedModel),
      normalized_prefix:[mutable(call),mutable(result)],wire_prefix:[mutable(call),mutable(result)]}};
  const aliases=new Map([['native','call_stable']]);
  const load=(value:JsonValue)=>ResponsesContinuation.restore(scope,identity,16384n,wire(value));
  const pending=mutable(raw);
  pending.checkpoint.normalized_prefix=[mutable(call)];pending.checkpoint.wire_prefix=[mutable(call)];
  assert.throws(()=>load(pending).withDurableToolResults([]));
  const completed=load(pending).withDurableToolResults([result]);
  const completedJson=record(parse(completed.encodeCheckpoint()));
  assert.deepEqual(array(record(completedJson.checkpoint!).wire_prefix!)[1],result);
  const changed={...result,output:'different evidence'};
  assert.throws(()=>load(raw).withDurableToolResults([changed]));
  assert.throws(()=>load(pending).withDurableToolResults([mutable(result),mutable(result)]));
  const inherited=load(raw).inheritForTurn(randomUUID(),aliases);
  assert.equal(inherited.savedRequestId(),null);
  const value=record(parse(inherited.encodeCheckpoint())),checkpoint=record(value.checkpoint!);
  assert.equal(value.schema_version,2n);
  assert.equal(record(array(checkpoint.normalized_prefix!)[0]!).call_id,'call_stable');
  assert.equal(record(array(checkpoint.wire_prefix!)[0]!).call_id,'native');
  assert.throws(()=>inherited.inheritForTurn(randomUUID(),aliases));
  const missing=mutable(raw);missing.checkpoint.normalized_prefix.pop();
  assert.throws(()=>load(missing).inheritForTurn(randomUUID(),aliases));
  assert.throws(()=>load(raw).inheritForTurn(scope,aliases));
});
