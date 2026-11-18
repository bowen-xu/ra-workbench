// Original model/chat_request.rs four inline tests, c54f796.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {ModelError,type CompletedModelItem,type ModelMessage,type ModelRequest,type ModelCapabilities} from '@research-assistant/agent-core/model';
import {encode,message,OutputTokenParameter} from '../../../../src/agent/model/chat-request.mts';
import {capture} from '../../../../src/agent/model/responses-native.mts';
import {mutable,nativeScope,record,array} from './fixture.mts';

const unsupported = (error:unknown) => error instanceof ModelError && error.code==='UnsupportedCapability';
function request(messages:readonly ModelMessage[],maxOutputTokens=1n):ModelRequest {
  return {requestId:randomUUID(),capturedHistory:null,
    model:{providerId:'fixture',modelId:'model',revision:null},messages,tools:[],
    maxOutputTokens,parallelToolCalls:false,reasoningEffort:null};
}
const capabilities:ModelCapabilities={vision:false,tools:true,parallelTools:false,reasoningEfforts:[]};
test('namespaced_common_and_legacy_native_calls_are_rejected_before_chat_encoding',()=>{
  for (const namespace of ['', 'foreign::']) {
    const original={type:'function_call',id:'fc',call_id:'call',name:'read',arguments:'{',namespace};
    const native=capture(original,nativeScope(),null,null);
    const legacy=mutable(native);
    assert.ok(legacy.native);
    const data=record(legacy.native.data);
    delete data.namespace_from_common;
    record(data.item!).namespace=namespace;
    if (legacy.normalized?.type==='toolCall') legacy.normalized.namespace=null;
    const common:CompletedModelItem={canonicalItemId:null,native:null,normalized:{
      type:'toolCall',callId:'call',name:'read',rawArgumentsJson:'{',namespace}};
    for (const item of [common,native,legacy]) {
      const input=request([{kind:'canonicalOutput',item},
        {kind:'toolResult',callId:'call',content:'unsupported',isError:true}]);
      assert.throws(()=>encode(input,capabilities,OutputTokenParameter.MaxTokens),unsupported);
    }
  }
});
test('interleaved_native_history_is_rejected_without_reordering_chat_messages',()=>{
  const input=mutable(request([
    {kind:'assistant',phase:null,content:[],toolCalls:[{
      namespace:null,callId:'call-1',name:'read',arguments:{},rawArgumentsJson:null}]},
    {kind:'assistant',phase:'commentary',content:[{kind:'text',text:'Reading'}],toolCalls:[]},
    {kind:'toolResult',callId:'call-1',content:'source',isError:false},
  ],128n));
  assert.throws(()=>encode(input,capabilities,OutputTokenParameter.MaxTokens),unsupported);
  input.messages.splice(1,1);
  const assistant=input.messages[0];assert.ok(assistant?.kind==='assistant');
  assistant.toolCalls[0]!.namespace='other';
  assert.throws(()=>encode(input,capabilities,OutputTokenParameter.MaxTokens),unsupported);
  assistant.toolCalls[0]!.namespace=null;
  const body=encode(input,capabilities,OutputTokenParameter.MaxTokens);
  const messages=array(body.messages!);
  assert.equal(record(array(record(messages[0]!).tool_calls!)[0]!).id,'call-1');
  assert.equal(record(messages[1]!).tool_call_id,'call-1');
  input.tools.push({namespace:'group',name:'read',description:'Read',parameters:{type:'object'}});
  assert.throws(()=>encode(input,capabilities,OutputTokenParameter.MaxTokens),unsupported);
});
test('chat_messages_do_not_send_responses_phase_metadata',()=>{
  for (const phase of [null,'commentary','finalAnswer'] as const) {
    const encoded=message({kind:'assistant',phase,content:[{kind:'text',text:'text'}],toolCalls:[]},false);
    assert.deepEqual(encoded,{role:'assistant',content:'text'});
  }
});
test('canonical_raw_intents_encode_without_parsing_and_keep_adjacent_call_groups',()=>{
  for (const raw of ['', '{', '[1]', 'null', '17', '"text"']) {
    const messages:ModelMessage[]=[];
    for (const [id,args] of [['bad',raw],['valid','{}']]) messages.push({kind:'canonicalOutput',item:{
      canonicalItemId:null,native:null,normalized:{type:'toolCall',callId:id!,name:'read',rawArgumentsJson:args!,namespace:null}}});
    for (const id of ['bad','valid']) messages.push({kind:'toolResult',callId:id,content:'result',isError:id==='bad'});
    const body=encode(request(messages),capabilities,OutputTokenParameter.MaxTokens);
    const encoded=array(body.messages!);
    assert.equal(encoded.length,3);
    assert.equal(record(record(array(record(encoded[0]!).tool_calls!)[0]!).function!).arguments,raw);
    assert.equal(record(array(record(encoded[0]!).tool_calls!)[1]!).id,'valid');
    assert.equal(record(encoded[1]!).tool_call_id,'bad');
  }
});
