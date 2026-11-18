// Original responses_transport/compaction_input/tests.rs: four complete prompt-only tests.
// Codex e363b08c prompt normalization; Copyright 2025 OpenAI, Apache-2.0.
import test from 'node:test';
import assert from 'node:assert/strict';
import {isDeepStrictEqual} from 'node:util';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {normalizeBody,normalizeRestoredMedia,AUDIO_OMITTED} from '../../../../src/agent/model/responses-transport/compaction-input.mts';
import {mutable,record,array} from '../model-contracts-original/fixture.mts';
test('ordinary_media_normalization_does_not_repair_or_remove_tool_pairs',()=>{
  const original={input:[
    {type:'function_call',call_id:'missing',name:'read',arguments:'{}'},
    {type:'function_call_output',call_id:'orphan',output:'original result'},
    {type:'message',role:'user',content:[{type:'input_audio',audio_url:'audio'}]},
    {type:'compaction',encrypted_content:'opaque',provider_extension:3n},
  ]};
  const prompt=mutable(original);normalizeRestoredMedia(prompt,true);
  assert.equal(prompt.input.length,4);for(const index of [0,1,3])assert.deepEqual(prompt.input[index],original.input[index]);
  assert.equal(record(array(record(prompt.input[2]!).content!)[0]!).text,AUDIO_OMITTED);
  assert.equal(record(array(record(original.input[2]!).content!)[0]!).audio_url,'audio');
});
test('repairs_each_call_family_without_mutating_original_or_replacing_successful_results',()=>{
  const original={input:[
    {type:'function_call',id:'fc_one',call_id:'same',name:'read',arguments:'{}'},
    {type:'custom_tool_call',id:'ctc_one',call_id:'same',input:'text'},
    {type:'tool_search_call',id:'tsc_one',call_id:'search'},
    {type:'local_shell_call',call_id:'shell',action:{type:'exec'}},
    {type:'function_call',call_id:'success',name:'read',arguments:'{}'},
    {type:'function_call_output',call_id:'success',output:'original evidence',metadata:{original:true}},
    {type:'function_call_output',call_id:'orphan',output:'orphan evidence'},
    {type:'tool_search_output',call_id:'server',execution:'server',tools:[{name:'kept'}]},
    {type:'tool_search_output',execution:'client',tools:[]},
    {type:'compaction',encrypted_content:'unchanged',vendor_field:1n},{type:'compaction_trigger'},
  ]};
  const body=mutable(original);normalizeBody(body,true);const items=array(body.input);
  assert.equal(record(items[1]!).type,'function_call_output');assert.equal(record(items[1]!).output,'aborted');
  const generatedId=record(items[1]!).id;assert.equal(typeof generatedId,'string');assert.ok((generatedId as string).startsWith('fco_'));
  assert.equal(record(items[3]!).type,'custom_tool_call_output');assert.deepEqual(record(items[5]!).tools,[]);
  assert.equal(record(items[7]!).type,'function_call_output');assert.ok(!Object.hasOwn(record(items[7]!),'id'));
  assert.ok(items.some(item=>isDeepStrictEqual(item,original.input[5])));
  assert.ok(!items.some(item=>isDeepStrictEqual(item,original.input[6])));
  for(let index=7;index<=10;index++)assert.ok(items.some(item=>isDeepStrictEqual(item,original.input[index])));
  const again=mutable(original);normalizeBody(again,true);
  assert.deepEqual(body,again,'prompt-only output IDs are stable across attempts');
  normalizeBody(again,true);assert.deepEqual(body,again,'normalization is idempotent');assert.equal(original.input.length,11);
});
test('client_orphans_are_removed_but_server_search_and_unassociated_search_are_kept',()=>{
  const body={input:[
    {type:'function_call_output',call_id:'missing',output:'lost'},
    {type:'custom_tool_call_output',call_id:'missing',output:'lost'},
    {type:'tool_search_output',call_id:'missing',execution:'client',tools:[]},
    {type:'tool_search_output',call_id:'missing',execution:'server',tools:[]},
    {type:'tool_search_output',execution:'client',tools:[]},
  ]};
  normalizeBody(body,true);assert.equal(body.input.length,2);assert.equal(record(body.input[0]!).execution,'server');
  assert.ok(!Object.hasOwn(record(body.input[1]!),'call_id'));
});
test('unsupported_media_are_explicit_placeholders_and_other_fields_remain_opaque',()=>{
  const original={input:[
    {type:'message',role:'user',content:[{type:'input_image',image_url:'fixture-image'},{type:'input_audio',audio_url:'fixture-audio'},
      {type:'input_text',text:'original'}],metadata:7n},
    {type:'custom_tool_call',call_id:'media',input:'read'},
    {type:'custom_tool_call_output',call_id:'media',output:[{type:'input_image',image_url:'tool-image'},
      {type:'input_audio',audio_url:'tool-audio'}],success:false},
    {type:'image_generation_call',result:'large image',status:'completed'},
    {type:'future_provider_item',content:[{type:'input_audio',data:'opaque'}]},
  ]};
  const body=mutable(original);normalizeBody(body,false);
  assert.equal(record(body.input[0]!).metadata,7n);
  const parts=array(record(body.input[0]!).content!),originalParts=array(record(original.input[0]!).content!);
  assert.deepEqual(parts[2],originalParts[2]);assert.equal(record(parts[0]!).type,'input_text');
  const omitted=record(parts[1]!).text;assert.equal(typeof omitted,'string');assert.ok((omitted as string).includes('audio content omitted'));
  assert.equal(record(array(record(body.input[2]!).output!)[0]!).type,'input_text');
  assert.equal(record(body.input[2]!).success,false);assert.equal(record(body.input[3]!).result,'');
  assert.deepEqual(body.input[4],original.input[4]);
  const supported=mutable(original);normalizeBody(supported,true);
  assert.deepEqual(array(record(supported.input[0]!).content!)[0],originalParts[0]);assert.deepEqual(supported.input[3],original.input[3]);
});
