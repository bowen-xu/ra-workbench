// Original native_item_history/raw_arguments.rs at c54f796.
import assert from 'node:assert/strict';import {test} from 'node:test';
import {ModelError,validateCompletedModelItem,ToolCallIntentSerde,validateModelRequest} from '@research-assistant/agent-core/model';
import type {ModelMessage} from '@research-assistant/agent-core/model';
import {MAX_EVENT_NAME_CHARS} from '@research-assistant/agent-core/protocol';
import {checkpoint,accounting,compaction} from '@research-assistant/agent-core/context';
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import {decodeJsonValue,encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {assembler,complete,done,model,uuid,capabilities} from './native-item-fixture.mts';
const codec=defineSerde<readonly checkpoint.StoredMessage[]>({kind:'array',item:checkpoint.StoredMessageSerde.shape});const code=(expected:string)=>(error:unknown)=>error instanceof ModelError&&error.code===expected;
test('completed_intents_keep_every_raw_string_through_checkpoint_request_and_accounting',()=>{
 for(const raw of ['', '{','[1,2]','null','17','"text"',' {\n"q":1 } ']){
  const stream=assembler(),item=complete({type:'toolCall',callId:'call',name:'read',rawArgumentsJson:raw,namespace:null},null),event=done(item);stream.push(event);assert.deepEqual(stream.completedItem(event),item);stream.push({kind:'completed',reason:'toolCalls',endTurn:null});assert.equal(stream.finish().toolCalls[0]?.rawArgumentsJson,raw);
  const messages:ModelMessage[]=[{kind:'user',content:[{kind:'text',text:'question'}],sourceItemId:null},{kind:'canonicalOutput',item},{kind:'toolResult',callId:'call',content:'parameter feedback',isError:true}],stored=checkpoint.storeMessages(messages),json=decodeJsonValue(codec.encode(stored));
  const normalized=(json as readonly Record<string,unknown>[])[1]?.item as {normalized:Record<string,unknown>};assert.ok(!Object.hasOwn(normalized.normalized,'arguments'));assert.equal(normalized.normalized.rawArgumentsJson,raw);const restored=checkpoint.restoreMessages(codec.decode(encodeJsonValue(json)),()=>null);assert.deepEqual(restored,messages);validateModelRequest({requestId:uuid(1),model:model(),messages:restored,tools:[],maxOutputTokens:1,parallelToolCalls:false,reasoningEffort:null,capturedHistory:null},capabilities());assert.notEqual(new accounting.Utf8JsonTokenEstimator().estimate(restored,[]),null);assert.doesNotThrow(()=>compaction.compactHistory(restored,65536n,65536n));
 }
});
test('old_double_copy_checkpoints_require_consistent_parameters_and_new_raw_is_authoritative',()=>{
 const old={callId:'call',name:'read',arguments:{x:1n},rawArgumentsJson:' { "x" : 1 } '};assert.equal(ToolCallIntentSerde.decode(encodeJsonValue(old)).rawArgumentsJson,' { "x" : 1 } ');assert.throws(()=>ToolCallIntentSerde.decode(encodeJsonValue({...old,rawArgumentsJson:'{"x":2}'})));
 for(const [arguments_,rawArgumentsJson] of [[null,'{}'],[{},'{'],[{},'']] as const)assert.throws(()=>ToolCallIntentSerde.decode(encodeJsonValue({callId:'call',name:'read',arguments:arguments_,rawArgumentsJson})));
 assert.equal(ToolCallIntentSerde.decode(encodeJsonValue({callId:'call',name:'read',arguments:{x:1n}})).rawArgumentsJson,'{"x":1}');assert.throws(()=>ToolCallIntentSerde.decode(encodeJsonValue({callId:'call',name:'read'})));
});
test('raw_arguments_keep_capacity_limits_and_canonical_done_replaces_partial_drafts',()=>{
 const item=(raw:string)=>done(complete({type:'toolCall',callId:'call',name:'read',rawArgumentsJson:raw,namespace:null},null));assert.throws(()=>assembler().push(item('{'.repeat(65537))),code('BudgetExceeded'));
 const draft=()=>{const stream=assembler();stream.push({kind:'toolCallStarted',callId:'call',name:'read'});stream.push({kind:'toolArgumentsDelta',callId:'call',delta:'{"x":'});return stream;};assert.throws(()=>draft().push(item('{'.repeat(65537))),code('BudgetExceeded'));
 for(const raw of ['[1]','{','',' {"x":2} ']){const stream=draft();stream.push(item(raw));stream.push({kind:'completed',reason:'toolCalls',endTurn:null});const calls=stream.finish().toolCalls;assert.equal(calls.length,1);assert.equal(calls[0]?.rawArgumentsJson,raw);}
 const stream=draft();stream.push({kind:'toolCallCompleted',callId:'call'});stream.push({kind:'completed',reason:'toolCalls',endTurn:null});assert.deepEqual(stream.finish().toolCalls,[{callId:'call',name:'read',namespace:null,rawArgumentsJson:'{"x":'}]);
});
test('tool_name_and_provider_call_identity_obey_the_existing_event_character_capacity',()=>{
 for(const [callId,name] of [['id','x'.repeat(MAX_EVENT_NAME_CHARS+1)],['i'.repeat(MAX_EVENT_NAME_CHARS+1),'read']]){const item=complete({type:'toolCall',callId:callId??'',name:name??'',rawArgumentsJson:'{}',namespace:null},null);assert.throws(()=>validateCompletedModelItem(item),code('BudgetExceeded'));assert.throws(()=>assembler().push(done(item)),code('BudgetExceeded'));assert.throws(()=>assembler().push({kind:'toolCallStarted',callId:callId??'',name:name??''}),code('BudgetExceeded'));}
 assert.doesNotThrow(()=>assembler().push(done(complete({type:'toolCall',callId:'id',name:'🦀'.repeat(MAX_EVENT_NAME_CHARS),rawArgumentsJson:'{',namespace:null},null))));
});
