// All original tests/input_queue.rs assertions at Workbench c54f796.
import assert from 'node:assert/strict';import {test} from 'node:test';
import {InputQueue,QueueError} from '@research-assistant/agent-core/input-queue';
import type {QueuedInput,QueueEdit} from '@research-assistant/agent-core/input-queue';
import {ConversationBindingSerde} from '@research-assistant/agent-core/conversation';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {uuid as id} from './model-history-fixture.mts';
const input=(n:number,text='input '+n):QueuedInput=>({id:id(n),text,userInput:[],origin:null});
const add=(queue:InputQueue,n:number)=>queue.apply(queue.revision(),{kind:'add',input:input(n)});
const code=(expected:string)=>(error:unknown)=>error instanceof QueueError&&error.code===expected;
test('entry_origin_survives_text_edits_preparation_release_and_restore',()=>{
 const origin={kind:'readingNote',resourceId:id(7)} as const,queue=new InputQueue(id(100)).apply(0n,{kind:'add',input:{...input(1,'original'),origin}}).apply(1n,{kind:'update',id:id(1),text:'edited elsewhere',userInput:[]}).apply(2n,{kind:'prepare',id:id(1)}).apply(3n,{kind:'release',id:id(1)}),restored=InputQueue.restore(id(100),queue.revision(),queue.paused(),queue.inputs(),queue.preparing());assert.deepEqual(restored.inputs()[0]?.origin,origin);assert.equal(restored.inputs()[0]?.text,'edited elsewhere');assert.equal(restored.paused(),true);
});
test('origin_is_typed_non_nil_resource_identity_and_cannot_carry_execution_fields',()=>{
 for(const resourceId of ['','not-a-uuid',id(0)])assert.throws(()=>new InputQueue(id(100)).apply(0n,{kind:'add',input:{...input(1,'text'),origin:{kind:'note',resourceId}}}),code('Invalid'));
 assert.throws(()=>ConversationBindingSerde.decode(encodeJsonValue({kind:'note',resourceId:id(1),permissions:['shell']})));assert.throws(()=>ConversationBindingSerde.decode(encodeJsonValue({kind:'unknown',resourceId:id(1)})));
});
test('restore_rejects_invalid_head_duplicates_and_invalid_text',()=>{
 const value=input(1,'saved');assert.throws(()=>InputQueue.restore(id(100),8n,false,[value],id(2)));assert.throws(()=>InputQueue.restore(id(100),8n,false,[value,value],null));assert.throws(()=>InputQueue.restore(id(100),8n,false,[],id(1)));const restored=InputQueue.restore(id(100),8n,true,[value],id(1));assert.equal(restored.revision(),8n);assert.equal(restored.preparing(),id(1));assert.equal(restored.paused(),true);assert.throws(()=>InputQueue.restore(id(100),8n,false,[input(1,'')],null));
});
test('edits_preserve_order_and_reject_stale_views_without_mutation',()=>{
 const queue=add(add(new InputQueue(id(100)),1),2),edited=queue.apply(2n,{kind:'update',id:id(1),text:'changed',userInput:[]});assert.equal(edited.inputs()[0]?.text,'changed');assert.equal(queue.inputs()[0]?.text,'input 1');assert.throws(()=>edited.apply(2n,{kind:'remove',id:id(1)}),code('Conflict'));const removed=edited.apply(3n,{kind:'reorder',ids:[id(2),id(1)]}).apply(4n,{kind:'remove',id:id(2)});assert.equal(removed.inputs()[0]?.id,id(1));assert.equal(removed.conversationId(),id(100));
});
test('reorder_requires_exact_permutation_and_duplicate_ids_cannot_replace_text',()=>{
 const queue=add(add(new InputQueue(id(100)),1),2);for(const ids of [[id(1)],[id(1),id(1)],[id(1),id(3)]])assert.throws(()=>queue.apply(2n,{kind:'reorder',ids}));assert.throws(()=>queue.apply(2n,{kind:'add',input:input(1,'replacement')}),code('Conflict'));assert.equal(queue.inputs()[0]?.text,'input 1');
});
test('preparation_locks_head_and_failed_preparation_retains_input_until_resume',()=>{
 const queue=add(add(new InputQueue(id(100)),1),2);assert.throws(()=>queue.apply(2n,{kind:'prepare',id:id(2)}),code('Conflict'));const claimed=queue.apply(2n,{kind:'prepare',id:id(1)});assert.throws(()=>claimed.apply(3n,{kind:'resume'}),code('Busy'));
 const edits:QueueEdit[]=[{kind:'remove',id:id(1)},{kind:'update',id:id(1),text:'late',userInput:[]},{kind:'reorder',ids:[id(2),id(1)]},{kind:'prepare',id:id(2)}];for(const edit of edits)assert.throws(()=>claimed.apply(3n,edit),code('Busy'));
 const released=claimed.apply(3n,{kind:'update',id:id(2),text:'tail',userInput:[]}).apply(4n,{kind:'release',id:id(1)});assert.equal(released.inputs().length,2);assert.equal(released.paused(),true);assert.throws(()=>released.apply(5n,{kind:'prepare',id:id(1)}),code('Paused'));const next=released.apply(5n,{kind:'resume'}).apply(6n,{kind:'prepare',id:id(1)});assert.throws(()=>next.apply(7n,{kind:'admitted',id:id(2)}),code('Conflict'));const admitted=next.apply(7n,{kind:'admitted',id:id(1)});assert.equal(admitted.inputs()[0]?.text,'tail');assert.equal(admitted.preparing(),null);
});
test('pause_preserves_claim_and_remaining_inputs_after_admission',()=>{const queue=add(add(new InputQueue(id(100)),1),2).apply(2n,{kind:'prepare',id:id(1)}).apply(3n,{kind:'pause'});assert.equal(queue.preparing(),id(1));const admitted=queue.apply(4n,{kind:'admitted',id:id(1)});assert.equal(admitted.paused(),true);assert.throws(()=>admitted.apply(5n,{kind:'prepare',id:id(2)}),code('Paused'));});
test('validates_utf8_byte_budget_identity_and_capacity',()=>{
 assert.throws(()=>new InputQueue(id(0)),code('Invalid'));let queue=new InputQueue(id(100));assert.throws(()=>queue.apply(0n,{kind:'add',input:input(1,' ')}),code('Invalid'));const longText='中'.repeat(21846);assert.equal(queue.apply(0n,{kind:'add',input:input(1,longText)}).inputs()[0]?.text,longText);for(let n=1;n<=64;n+=1)queue=add(queue,n);assert.throws(()=>queue.apply(64n,{kind:'add',input:input(65,'full')}),code('Capacity'));assert.equal(queue.inputs().length,64);
});
test('individual_pause_skips_entries_and_admission_removes_only_the_claimed_entry',()=>{
 let queue=new InputQueue(id(100));for(let n=1;n<=3;n+=1)queue=queue.apply(queue.revision(),{kind:'add',input:input(n,'message '+n)});queue=queue.apply(queue.revision(),{kind:'pauseInput',id:id(1)});assert.equal(queue.paused(),false);assert.equal(queue.nextInput()?.id,id(2));assert.throws(()=>queue.apply(queue.revision(),{kind:'prepare',id:id(1)}),code('Paused'));queue=queue.apply(queue.revision(),{kind:'prepare',id:id(2)});assert.throws(()=>queue.apply(queue.revision(),{kind:'pauseInput',id:id(2)}),code('Busy'));assert.throws(()=>queue.apply(queue.revision(),{kind:'resumeInput',id:id(1)}),code('Busy'));queue=queue.apply(queue.revision(),{kind:'pauseInput',id:id(3)}).apply(queue.revision()+1n,{kind:'admitted',id:id(2)});assert.deepEqual(queue.inputs().map(input=>input.id),[id(1),id(3)]);assert.equal(queue.nextInput(),null);queue=queue.apply(queue.revision(),{kind:'resumeInput',id:id(3)});assert.equal(queue.nextInput()?.id,id(3));assert.equal(queue.inputPaused(id(1)),true);
});
test('paused_identity_survives_edit_reorder_restore_and_single_resume_after_stop',()=>{
 let queue=new InputQueue(id(100));for(let n=1;n<=2;n+=1)queue=queue.apply(queue.revision(),{kind:'add',input:input(n,'message '+n)});queue=queue.apply(queue.revision(),{kind:'pauseInput',id:id(1)});queue=queue.apply(queue.revision(),{kind:'update',id:id(1),text:'edited',userInput:[]});queue=queue.apply(queue.revision(),{kind:'reorder',ids:[id(2),id(1)]});const restored=InputQueue.restoreWithPausedInputs(id(100),queue.revision(),false,queue.inputs(),null,[id(1)]);assert.ok(restored.equals(queue));assert.throws(()=>queue.apply(queue.revision()-1n,{kind:'resumeInput',id:id(1)}),code('Conflict'));queue=queue.apply(queue.revision(),{kind:'pause'});queue=queue.apply(queue.revision(),{kind:'resumeInput',id:id(1)});assert.equal(queue.paused(),false);assert.equal(queue.inputPaused(id(2)),true);assert.equal(queue.nextInput()?.id,id(1));assert.throws(()=>InputQueue.restoreWithPausedInputs(id(100),0n,false,queue.inputs(),null,[id(7)]));assert.throws(()=>InputQueue.restoreWithPausedInputs(id(100),0n,false,queue.inputs(),null,[id(1),id(1)]));
});
