// Original tests/model_stream/{canonical_message,canonical_tool,output_order}.rs.
import assert from 'node:assert/strict';import {test} from 'node:test';
import {ModelError,ResponseAssembler} from '@research-assistant/agent-core/model';
import type {ModelOutputItemId,ModelStreamEvent} from '@research-assistant/agent-core/model';
import {assembler,call,delta,done,identity,canonical,message} from './model-stream-fixture.mts';
const code=(expected:string)=>(error:unknown)=>error instanceof ModelError&&error.code===expected;
function doneMessage(itemId:string,text:string):ModelStreamEvent{return{kind:'outputItemDone',item:{canonicalItemId:null,normalized:{type:'message',itemId,text,phase:'finalAnswer'},native:null}};}
function draft(response:ResponseAssembler,itemId:string,text:string):void{response.push({kind:'assistantMessageStarted',itemId,phase:'commentary'});response.push({kind:'assistantTextDelta',itemId,text});}
test('authoritative_done_replaces_interleaved_draft_bodies_and_known_phases',()=>{
 const response=assembler();draft(response,'a','draft🙂');draft(response,'b','second');response.push({kind:'assistantTextDelta',itemId:'a',text:'tail'});response.push(doneMessage('a','corrected🧪'));assert.equal(response.partialText(),'corrected🧪second');response.push(doneMessage('b',''));response.push({kind:'completed',reason:'stop',endTurn:null});
 const result=response.finish();assert.equal(result.text,'corrected🧪');assert.deepEqual(result.output[0],{type:'message',itemId:'a',text:'corrected🧪',phase:'finalAnswer'});assert.deepEqual(result.output[1],{type:'message',itemId:'b',text:'',phase:'finalAnswer'});
});
test('canonical_correction_keeps_body_budget_and_closed_item_protection',()=>{
 let response=assembler();draft(response,'a','draft');assert.throws(()=>response.push(doneMessage('a','x'.repeat(65))),code('BudgetExceeded'));response=assembler();draft(response,'a','draft');response.push(doneMessage('a','corrected'));assert.throws(()=>response.push(doneMessage('a','again')),code('InvalidStream'));
});
test('canonical_tool_arguments_replace_each_interleaved_draft_exactly',()=>{
 const response=assembler();call(response,'a');delta(response,'a','{"value":"draft"}');call(response,'b');delta(response,'b','{"unfinished":');response.push(canonical('a','read',' {"value":"done"} '));response.push(canonical('b','read',''));response.push({kind:'completed',reason:'toolCalls',endTurn:null});const result=response.finish();
 assert.equal(result.toolCalls.length,2);assert.deepEqual(result.toolCalls.map(call=>[call.callId,call.rawArgumentsJson]),[['a',' {"value":"done"} '],['b','']]);assert.equal(result.output[0]?.type,'toolCall');assert.equal(result.output[1]?.type,'toolCall');
});
test('canonical_tool_correction_keeps_budget_identity_and_closed_call_boundaries',()=>{
 let response=assembler();call(response,'a');delta(response,'a','{}');assert.throws(()=>response.push(canonical('a','read','x'.repeat(129))),code('BudgetExceeded'));response=assembler();call(response,'a');delta(response,'a','{}');assert.throws(()=>response.push(canonical('a','','{}')),code('InvalidStream'));
 for(const late of [canonical('a','read','{}'),{kind:'toolArgumentsDelta',callId:'a',delta:'late'}] as const){const response=assembler();call(response,'a');delta(response,'a','{"draft":true}');response.push(canonical('a','read','{}'));assert.throws(()=>response.push(late),code('InvalidStream'));}
});
test('canonical_done_owns_name_and_namespace_without_reopening_a_call',()=>{
 const response=assembler();call(response,'a');delta(response,'a','{"draft":true}');response.push({kind:'outputItemDone',item:{canonicalItemId:null,normalized:{type:'toolCall',callId:'a',name:'write',rawArgumentsJson:'{"final":true}',namespace:'foreign::'},native:null}});response.push({kind:'completed',reason:'toolCalls',endTurn:null});
 assert.deepEqual(response.finish().toolCalls[0],{callId:'a',name:'write',namespace:'foreign::',rawArgumentsJson:'{"final":true}'});
});
test('terminal_order_cannot_reorder_already_accepted_messages_or_calls',()=>{
 const response=assembler();message(response,'second','B');call(response,'b');delta(response,'b','{}');done(response,'b');message(response,'first','A');call(response,'a');delta(response,'a','{}');done(response,'a');assert.throws(()=>response.push({kind:'outputOrder',items:[{kind:'message',id:'first'},{kind:'toolCall',id:'a'},{kind:'message',id:'second'},{kind:'toolCall',id:'b'}]}),code('InvalidStream'));
 const items=response.completedItems();assert.deepEqual(items.flatMap(item=>item.normalized?.type==='toolCall'?[item.normalized.callId]:[]),['b','a']);assert.equal(items[0]?.normalized?.type,'message');assert.equal(items[0]?.normalized?.type==='message'?items[0].normalized.itemId:null,'second');assert.throws(()=>response.finish());
});
test('sparse_response_does_not_claim_the_requested_model_was_observed',()=>{
 const response=new ResponseAssembler({textBytes:64n,argumentBytes:64n,toolCalls:1n}).withRequestedModel(identity());response.push({kind:'startedWithoutModel',responseId:'sparse'});response.push({kind:'textDelta',text:'hello'});response.push({kind:'completed',reason:'stop',endTurn:null});const result=response.finish();assert.deepEqual(result.actualModel,identity());assert.equal(result.actualModelObserved,false);
});
test('terminal_order_cannot_omit_duplicate_or_invent_an_observed_item',()=>{
 const orders:readonly(readonly ModelOutputItemId[])[]=[[],[{kind:'message',id:'unknown'}],[{kind:'message',id:'item'},{kind:'message',id:'item'}]];
 for(const items of orders){const response=assembler();message(response,'item','text');assert.throws(()=>response.push({kind:'outputOrder',items}),code('InvalidStream'));assert.throws(()=>response.finish());}
 const response=assembler();message(response,'item','text');response.push({kind:'outputOrder',items:[{kind:'message',id:'item'}]});assert.throws(()=>response.push({kind:'assistantMessageStarted',itemId:'late',phase:null}),code('InvalidStream'));
});
