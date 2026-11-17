// Original native_item_history.rs assertions at Workbench c54f796.
import {inspect} from 'node:util';
import assert from 'node:assert/strict';import {test} from 'node:test';
import {NativeItemData,NativeItemError,AgentEvent,canonicalItemSourceDebug,MAX_NATIVE_ITEM_BYTES} from '@research-assistant/agent-core/protocol';
import type {CanonicalItemSource,ItemKind,AssistantMessagePhase} from '@research-assistant/agent-core/protocol';
import {ModelError,argumentsJson,validateCompletedModelItem} from '@research-assistant/agent-core/model';
import type {ModelMessage} from '@research-assistant/agent-core/model';
import {checkpoint,accounting} from '@research-assistant/agent-core/context';
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import {model,native,complete,done,assembler,uuid} from './native-item-fixture.mts';
const code=(expected:string)=>(error:unknown)=>error instanceof ModelError&&error.code===expected;
test('native_envelope_roundtrips_unknown_fields_and_never_debugs_opaque_material',()=>{
 const base=native('reasoning','r');if(base===null)throw new Error('original native fixture');const value={...base,extra:{future:{signature:'other-opaque'}}},data=NativeItemData.fromWire(value),text=data.toJson();assert.deepEqual(NativeItemData.fromJson(text).toWire(),value);assert.ok(!JSON.stringify(data.debug()).includes('opaque-signature'));assert.ok(!JSON.stringify(data.debug()).includes('other-opaque'));
 const source:CanonicalItemSource={attemptId:uuid(3),ordinal:0,providerItemId:'r',providerDataJson:text};assert.ok(!inspect(canonicalItemSourceDebug(source)).includes('opaque-signature'));
 assert.throws(()=>NativeItemData.fromWire({...value,schema_version:2}).validate(),error=>error instanceof NativeItemError&&error.code==='UnsupportedVersion');assert.throws(()=>NativeItemData.fromWire({...value,data:{payload:'x'.repeat(MAX_NATIVE_ITEM_BYTES)}}).validate(),error=>error instanceof NativeItemError&&error.code==='ByteLimit');
});
test('done_items_preserve_native_only_order_raw_arguments_and_sparse_message_suffix',()=>{
 const value=assembler(),reasoning=done(complete(null,native('reasoning','r')));value.push(reasoning);assert.equal(value.completedItem(reasoning)?.normalized,null);value.push({kind:'assistantMessageStarted',itemId:'m',phase:'finalAnswer'});value.push({kind:'assistantTextDelta',itemId:'m',text:'你'});
 const message=done(complete({type:'message',itemId:'m',text:'你🙂\0tail',phase:null},native('message','m')));value.push(message);assert.deepEqual(value.completedItem(message)?.normalized,{type:'message',itemId:'m',text:'你🙂\0tail',phase:'finalAnswer'});
 const raw='{\n  "q": 1\n}';value.push(done(complete({type:'toolCall',callId:'c',name:'read',rawArgumentsJson:raw,namespace:null},native('function_call','fc'))));assert.equal(value.completedItems().length,3);value.push({kind:'completed',reason:'toolCalls',endTurn:true});const response=value.finish();assert.equal(response.output.length,2);assert.equal(response.toolCalls[0]?.rawArgumentsJson,raw);assert.equal(response.text,'你🙂\0tail');assert.equal(response.actualModelObserved,false);
});
test('native_duplicate_and_function_calls_without_normalized_intent_are_rejected',()=>{
 const item=complete(null,native('reasoning','r')),value=assembler();value.push(done(item));assert.throws(()=>value.push(done(item)),code('InvalidStream'));assert.throws(()=>value.finish());for(const kind of ['message','function_call'])assert.throws(()=>validateCompletedModelItem(complete(null,native(kind,'x'))),code('InvalidStream'));
 assert.throws(()=>argumentsJson({namespace:null,callId:'c',name:'read',arguments:{q:1n},rawArgumentsJson:'{"q":2}'}),code('InvalidStream'));
});
test('provider_native_events_require_complete_matching_extension_and_have_no_draft_route',()=>{
 const source:CanonicalItemSource={attemptId:uuid(3),ordinal:0,providerItemId:'r',providerDataJson:NativeItemData.fromWire(native('reasoning','r')).toJson()};
 const event=(kind:ItemKind,text:string,phase:AssistantMessagePhase|null,source:CanonicalItemSource|null)=>AgentEvent.new(uuid(1),1n,0n,uuid(2),{type:'itemAccepted',turnId:uuid(2),itemId:uuid(5),kind,text,phase,source});
 assert.doesNotThrow(()=>event({type:'providerNative',itemType:'reasoning'},'',null,source));assert.throws(()=>event({type:'providerNative',itemType:'reasoning'},'fake text',null,source));assert.throws(()=>event({type:'providerNative',itemType:'reasoning'},'',null,null));assert.throws(()=>event({type:'providerNative',itemType:'other'},'',null,source));assert.throws(()=>AgentEvent.new(uuid(1),1n,0n,uuid(2),{type:'itemStarted',turnId:uuid(2),itemId:uuid(5),kind:{type:'providerNative',itemType:'reasoning'}}));
});
test('canonical_context_roundtrip_retains_exact_arguments_native_data_and_user_origin',()=>{
 const raw='{ "q" : 1 }',item={...complete({type:'toolCall',callId:'c',name:'read',rawArgumentsJson:raw,namespace:null},native('function_call','fc')),canonicalItemId:uuid(11)};
 const messages:ModelMessage[]=[{kind:'user',content:[{kind:'text',text:'question'}],sourceItemId:uuid(10)},{kind:'canonicalOutput',item},{kind:'toolResult',callId:'c',content:'result',isError:false}];const stored=checkpoint.storeMessages(messages),codec=defineSerde<readonly checkpoint.StoredMessage[]>({kind:'array',item:checkpoint.StoredMessageSerde.shape});assert.deepEqual(checkpoint.restoreMessages(codec.decode(codec.encode(stored)),()=>null),messages);
 const legacy=checkpoint.StoredMessageSerde.decode(new TextEncoder().encode('{"role":"user","content":[{"type":"text","text":"legacy"}]}'));assert.equal(legacy.role==='user'?legacy.source_item_id:'wrong',null);assert.equal(new accounting.Utf8JsonTokenEstimator().estimate(messages,[]),null,'opaque is unknown, not zero');
});
