// Original execution/compaction_hooks/handlers/tests.rs two tests and full collector fixture.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {HandlerCollector} from '../../../../src/agent/execution/compaction-hooks/handlers.mts';
import {mutable} from '../model-contracts-original/fixture.mts';
const id=(value:number)=>`00000000-0000-0000-0000-${value.toString(16).padStart(12,'0')}`;
function collector():HandlerCollector {
  const value=HandlerCollector.new({operation_id:id(1),conversation_id:id(2),turn_id:id(3),phase:'manual',stage:'preCompact',
    model:{providerId:'test',modelId:'model',revision:null}},[id(10),id(11)]);
  assert.ok(value);return value;
}
test('missing_completion_rejects_success_but_cancellation_preserves_finished_status',()=>{
  const value=collector();value.notify(id(10),value.request,{kind:'started'});
  value.notify(id(10),value.request,{kind:'completed',outcome:'continue'});
  assert.equal(value.completed('continue'),null);assert.deepEqual(value.completed('canceled'),[[id(10),'continue'],[id(11),'canceled']]);
});
test('duplicate_unknown_or_wrong_identity_callbacks_cannot_complete_audit',()=>{
  for(let mode=0;mode<3;mode++) {
    const value=collector(),request=mutable(value.request);let selected=id(10);
    if(mode===0)value.notify(selected,request,{kind:'started'});
    else if(mode===1)selected=id(99);
    else request.turn_id=randomUUID();
    value.notify(selected,request,{kind:'started'});assert.equal(value.completed('canceled'),null);
  }
});
