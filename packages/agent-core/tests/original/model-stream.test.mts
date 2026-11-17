// Original assertions from tests/model_stream.rs at Workbench c54f796.
import assert from 'node:assert/strict';import {test} from 'node:test';
import {ModelError,validateModelRequest} from '@research-assistant/agent-core/model';
import type {ModelStreamEvent,ModelMessage} from '@research-assistant/agent-core/model';
import {assembler,call,delta,done,identity,request,capabilities} from './model-stream-fixture.mts';
const code=(expected:string)=>(error:unknown)=>error instanceof ModelError&&error.code===expected;
test('interleaved_calls_keep_identity_and_complete_json_in_done_admission_order',()=>{
 const response=assembler();call(response,'a');call(response,'b');delta(response,'a','{"path":');delta(response,'b','{"path":"b.tex"}');done(response,'b');delta(response,'a','"a.tex"}');done(response,'a');response.push({kind:'usage',usage:{inputTokens:10n,outputTokens:null}});response.push({kind:'completed',reason:'toolCalls',endTurn:null});
 const result=response.finish();assert.deepEqual(result.toolCalls.map(call=>call.callId),['b','a']);assert.equal(result.toolCalls[0]?.rawArgumentsJson,'{"path":"b.tex"}');assert.equal(result.toolCalls[1]?.rawArgumentsJson,'{"path":"a.tex"}');assert.equal(result.usage.inputTokens,10n);assert.deepEqual(result.actualModel,identity());
});
test('eof_never_finishes_a_response_and_done_keeps_unparsed_arguments',()=>{
 let response=assembler();response.push({kind:'textDelta',text:'partial'});call(response,'a');delta(response,'a','{}');done(response,'a');assert.equal(response.partialText(),'partial');assert.throws(()=>response.finish(),code('IncompleteStream'));
 response=assembler();call(response,'a');delta(response,'a','{"path":');assert.doesNotThrow(()=>done(response,'a'));assert.throws(()=>response.finish());
});
test('duplicate_unknown_and_completed_calls_reject_further_stream_data',()=>{
 const events:readonly ModelStreamEvent[]=[{kind:'toolCallStarted',callId:'a',name:'read'},{kind:'toolArgumentsDelta',callId:'missing',delta:'{}'},{kind:'toolArgumentsDelta',callId:'a',delta:'extra'}];
 for(const event of events){const response=assembler();call(response,'a');delta(response,'a','{}');done(response,'a');assert.throws(()=>response.push(event),code('InvalidStream'));assert.throws(()=>response.finish());}
});
test('truncation_filtering_and_wrong_finish_reasons_do_not_return_calls',()=>{
 const partial=assembler();call(partial,'partial');delta(partial,'partial','{"unfinished":');partial.push({kind:'completed',reason:'length',endTurn:null});assert.throws(()=>partial.finish(),code('Truncated'));
 for(const [reason,error] of [['length','Truncated'],['filtered','Filtered']] as const){const response=assembler();call(response,'a');delta(response,'a','{}');done(response,'a');response.push({kind:'completed',reason,endTurn:null});assert.throws(()=>response.finish(),code(error));}
 const response=assembler();assert.throws(()=>response.push({kind:'completed',reason:'toolCalls',endTurn:null}),code('InvalidStream'));
});
test('budgets_and_usage_regression_are_enforced',()=>{
 let response=assembler();assert.throws(()=>response.push({kind:'textDelta',text:'界'.repeat(22)}),code('BudgetExceeded'));
 response=assembler();call(response,'a');assert.throws(()=>response.push({kind:'toolArgumentsDelta',callId:'a',delta:'x'.repeat(129)}),code('BudgetExceeded'));
 response=assembler();response.push({kind:'usage',usage:{inputTokens:10n,outputTokens:null}});assert.throws(()=>response.push({kind:'usage',usage:{inputTokens:9n,outputTokens:null}}),code('InvalidStream'));
});
test('unsupported_images_and_tools_fail_before_any_transport',()=>{
 const input=request([{kind:'user',content:[{kind:'image',mediaType:'image/png',bytes:Uint8Array.of(1,2)}],sourceItemId:null}]);assert.throws(()=>validateModelRequest(input,{...capabilities(),vision:false}),code('UnsupportedCapability'));
 assert.throws(()=>validateModelRequest({...input,tools:[{namespace:null,name:'read',description:'read',parameters:{type:'object'}}]},{...capabilities(),tools:false}),code('UnsupportedCapability'));
});
test('tool_history_requires_matching_results_before_next_assistant_or_user',()=>{
 const assistant:ModelMessage={kind:'assistant',phase:null,content:[],toolCalls:[{namespace:null,rawArgumentsJson:null,callId:'a',name:'read',arguments:{}}]},result:ModelMessage={kind:'toolResult',callId:'a',content:'paper',isError:false};
 assert.doesNotThrow(()=>validateModelRequest(request([assistant,result]),capabilities()));assert.throws(()=>validateModelRequest(request([assistant]),capabilities()),code('InvalidRequest'));assert.throws(()=>validateModelRequest(request([result]),capabilities()),code('InvalidRequest'));
 assert.throws(()=>validateModelRequest(request([assistant,{kind:'user',content:[{kind:'text',text:'next'}],sourceItemId:null}]),capabilities()),code('InvalidRequest'));
});
test('reasoning_requires_exact_model_capability_without_silent_normalization',()=>{
 const input=request([{kind:'user',content:[{kind:'text',text:'read'}],sourceItemId:null}]);assert.doesNotThrow(()=>validateModelRequest(input,capabilities()));assert.throws(()=>validateModelRequest({...input,reasoningEffort:'medium'},capabilities()),code('UnsupportedCapability'));
 const profile={...capabilities(),reasoningEfforts:['medium']};assert.doesNotThrow(()=>validateModelRequest({...input,reasoningEffort:'medium'},profile));assert.throws(()=>validateModelRequest({...input,reasoningEffort:'high'},profile),code('UnsupportedCapability'));
 for(const invalid of ['',' medium','medium ','med\0ium'])assert.throws(()=>validateModelRequest({...input,reasoningEffort:invalid},profile),code('InvalidRequest'));
});
