// Original model/responses_request.rs: eight inline tests and full multimodal fixture.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import type {ModelCapabilities,ModelRequest,ToolDefinition} from '@research-assistant/agent-core/model';
import {decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {encodeResponsesRequest,encodeTools,ResponsesEndpointKind} from '../../../../src/agent/model/responses-request.mts';
import {mutable,record,array,failure} from './fixture.mts';

function request() {
  const value:ModelRequest={requestId:randomUUID(),capturedHistory:null,
    model:{providerId:'openai',modelId:'fixture',revision:null},messages:[
      {kind:'system',text:'Research rules'},
      {kind:'user',content:[{kind:'text',text:'Read this'},
        {kind:'image',mediaType:'image/png',bytes:Uint8Array.from([1,2])}],sourceItemId:null},
      {kind:'assistant',phase:null,content:[],toolCalls:[{namespace:null,callId:'call-1',name:'read',
        arguments:{path:'a.tex'},rawArgumentsJson:null}]},
      {kind:'toolResult',callId:'call-1',content:'missing',isError:true},
    ],tools:[{namespace:null,name:'read',description:'Read source',parameters:{type:'object'}}],
    maxOutputTokens:4000n,parallelToolCalls:false,reasoningEffort:'medium'};
  return mutable(value);
}
const capabilities=():ModelCapabilities=>({vision:true,tools:true,parallelTools:true,reasoningEfforts:['medium']});
test('parsed_call_namespace_is_preserved_on_responses_history',()=>{
  const input=request();const assistant=input.messages[2];assert.ok(assistant?.kind==='assistant','expected assistant');
  assistant.toolCalls[0]!.namespace='tools.';
  const body=encodeResponsesRequest(input,capabilities(),ResponsesEndpointKind.Platform);
  const call=array(body.input!).map(record).find(item=>item.type==='function_call');assert.ok(call);
  assert.equal(call.namespace,'tools.');assert.equal(call.name,'read');
});
test('namespace_catalog_matches_codex_grouping_and_keeps_plain_identity',()=>{
  const input=request();const qualified=mutable(input.tools[0]!);
  qualified.namespace='tools.';qualified.name='write';input.tools.push(mutable(qualified));
  qualified.name='read';input.tools.push(qualified);
  const tools=array(encodeResponsesRequest(input,capabilities(),ResponsesEndpointKind.Platform).tools!).map(record);
  assert.equal(tools[0]!.type,'function');assert.equal(tools[0]!.name,'read');
  assert.equal(tools[1]!.type,'namespace');assert.equal(tools[1]!.name,'tools.');
  assert.equal(tools[1]!.description,'Tools in the tools. namespace.');
  assert.equal(record(array(tools[1]!.tools!)[0]!).name,'read');
  assert.equal(record(array(tools[1]!.tools!)[1]!).name,'write');
});
test('namespaces_keep_first_catalog_position_and_sort_only_their_members',()=>{
  const tool=(namespace:string|null,name:string):ToolDefinition=>({namespace,name,description:name,parameters:{type:'object'}});
  const catalog=encodeTools([tool('alpha','z'),tool(null,'plain'),tool('beta','z'),tool('alpha','a'),tool('beta','a')]);
  assert.deepEqual(catalog.map(item=>record(item).name),['alpha','plain','beta']);
  for (const index of [0,2]) assert.deepEqual(array(record(catalog[index]!).tools!).map(item=>record(item).name),['a','z']);
});
test('assistant_message_phases_are_replayed_without_coalescing_items',()=>{
  const input=request();input.messages=[
    {kind:'user',content:[{kind:'text',text:'inspect'}],sourceItemId:null},
    {kind:'assistant',phase:'commentary',content:[{kind:'text',text:'Checking the source.'}],toolCalls:[]},
    {kind:'assistant',phase:'finalAnswer',content:[{kind:'text',text:'The source confirms it.'}],toolCalls:[]},
    {kind:'assistant',phase:null,content:[{kind:'text',text:'Legacy text.'}],toolCalls:[]},
  ];
  for (const endpoint of [ResponsesEndpointKind.Platform,ResponsesEndpointKind.ChatGpt]) {
    const items=array(encodeResponsesRequest(input,capabilities(),endpoint).input!);
    assert.equal(items.length,4);assert.equal(record(items[1]!).phase,'commentary');
    assert.equal(record(items[2]!).phase,'final_answer');assert.ok(!Object.hasOwn(record(items[3]!),'phase'));
  }
});
test('commentary_after_a_tool_call_keeps_its_place_before_the_result',()=>{
  const input=request();input.messages.splice(3,0,{kind:'assistant',phase:'commentary',
    content:[{kind:'text',text:'Reading the requested source.'}],toolCalls:[]});
  const items=array(encodeResponsesRequest(input,capabilities(),ResponsesEndpointKind.Platform).input!).map(record);
  assert.equal(items[2]!.type,'function_call');assert.equal(items[3]!.phase,'commentary');
  assert.equal(items[4]!.type,'function_call_output');assert.equal(items[4]!.call_id,'call-1');
});
test('developer_fragments_preserve_role_and_order_without_entering_user_content',()=>{
  const input=request();input.messages.splice(1,0,{kind:'developer',text:'trusted guidance'});
  for (const endpoint of [ResponsesEndpointKind.Platform,ResponsesEndpointKind.ChatGpt]) {
    const items=array(encodeResponsesRequest(input,capabilities(),endpoint).input!);
    assert.deepEqual(items[1],{role:'developer',content:'trusted guidance'});
    assert.equal(record(items[2]!).role,'user');
  }
});
test('maps_ordered_multimodal_history_and_explicit_profiles',()=>{
  const input=request();const platform=encodeResponsesRequest(input,capabilities(),ResponsesEndpointKind.Platform);
  const items=array(platform.input!).map(record);
  assert.equal(items[0]!.role,'developer');
  assert.equal(record(array(items[1]!.content!)[1]!).image_url,'data:image/png;base64,AQI=');
  assert.equal(items[2]!.call_id,'call-1');assert.equal(items[3]!.call_id,'call-1');
  assert.equal(typeof items[3]!.output,'string');
  const output=decodeJsonValue(Buffer.from(items[3]!.output as string));
  assert.deepEqual(output,{is_error:true,content:'missing'});
  assert.equal(platform.max_output_tokens,4000n);assert.equal(platform.store,false);
  assert.equal(record(platform.reasoning!).effort,'medium');
  assert.ok(!Object.hasOwn(platform,'previous_response_id'));
  const chatgpt=encodeResponsesRequest(input,capabilities(),ResponsesEndpointKind.ChatGpt);
  assert.ok(!Object.hasOwn(chatgpt,'max_output_tokens'));assert.equal(chatgpt.instructions,'');
  assert.equal(record(chatgpt.reasoning!).effort,'medium');
});
test('refuses_lossy_or_orphaned_history',()=>{
  let input=request();input.messages.pop();
  assert.throws(()=>encodeResponsesRequest(input,capabilities(),ResponsesEndpointKind.Platform),failure('InvalidRequest'));
  input=request();input.messages.push({kind:'assistant',phase:null,
    content:[{kind:'image',mediaType:'image/png',bytes:Uint8Array.from([1])}],toolCalls:[]});
  assert.throws(()=>encodeResponsesRequest(input,capabilities(),ResponsesEndpointKind.Platform),failure('UnsupportedCapability'));
});
