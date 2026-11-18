// Original responses_continuation/tests/authority.rs: explicit host authority vs historical hook.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {ResponsesContinuation,projectOutput} from '../../../../src/agent/model/responses-continuation.mts';
import {account,model,input,receipt,messageOutput,mutable,record,parse,wire as encodeWire} from './fixture.mts';

test('explicit_authority_preserves_leading_hook_across_restore_and_rule_refresh',async()=>{
  const scope=randomUUID(),state=ResponsesContinuation.new(scope,model(),16384n);
  const window=[{type:'compaction',encrypted_content:'boundary state'}];
  state.bindWindowSync(account,model(),window);
  const hook={role:'developer',content:'historical hook'};
  const original=[{role:'developer',content:'old authority'},mutable(hook),mutable(input()[0]!)];
  const wire=state.prepareScopedSync(account,model(),mutable(original),1n,false);
  assert.deepEqual(wire[1],window[0]);assert.deepEqual(wire[2],hook);
  const output=messageOutput('done');
  const result=mutable(receipt(mutable(original),wire,mutable(output)));result.authority_items=1n;
  state.preserveSync(result);
  const encoded=state.encodeCheckpoint(),raw=record(parse(encoded));
  assert.equal(raw.schema_version,3n);assert.equal(record(raw.checkpoint!).authority_items,1n);
  const restored=ResponsesContinuation.restore(scope,model(),16384n,encoded).inheritForTurn(randomUUID(),new Map());
  const next=[{role:'developer',content:'new authority'},...mutable(original.slice(1)),...projectOutput(output),
    {role:'user',content:'fresh'}];
  const updated=restored.prepareScopedSync(account,model(),mutable(next),1n,false);
  assert.deepEqual(updated.slice(0,3),[next[0],window[0],hook]);
  assert.equal(updated.filter(item=>isDeepStrictEqual(item,hook)).length,1);
  assert.ok(!updated.some(item=>record(item).content==='old authority'));
  for (const boundary of [99n,null]) {
    const invalid=mutable(raw);record(invalid.checkpoint!).authority_items=boundary;
    assert.throws(()=>ResponsesContinuation.restore(scope,model(),16384n,encodeWire(invalid)));
  }
  assert.throws(()=>restored.prepareScopedSync(account,model(),input(),1n,false));
});
