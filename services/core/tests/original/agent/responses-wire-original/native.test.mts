// Original model/responses_native/tests.rs, eleven original tests, c54f796.
import test from 'node:test';
import assert from 'node:assert/strict';
import {inspect} from 'node:util';
import {CompletedModelItemSerde,type CompletedModelItem} from '@research-assistant/agent-core/model';
import {NativeItemData} from '@research-assistant/agent-core/protocol';
import {readShape,writeShape} from '@research-assistant/workbench-backend-sdk/serde';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {capture,render,hasToolNamespace,validateScope,validateChatgptScope} from '../../../../src/agent/model/responses-native.mts';
import {encodeResponsesRequest,ResponsesEndpointKind} from '../../../../src/agent/model/responses-request.mts';
import {nativeScope,mutable,record,array,failure,nativeRequest,nativeMessage} from './fixture.mts';

const capabilities={vision:false,tools:true,parallelTools:false,reasoningEfforts:[]};
const restored=(item:CompletedModelItem)=>readShape(CompletedModelItemSerde.shape,writeShape(CompletedModelItemSerde.shape,item)) as CompletedModelItem;
test('message_template_round_trips_parts_unknown_fields_and_unicode_without_body_copy',()=>{
  const original={id:'msg-1',type:'message',role:'assistant',phase:'commentary',
    future_item:{signature:'metadata'},content:[
      {type:'output_text',text:'你🙂\0',annotations:[{type:'citation',future:17n}]},
      {type:'refusal',refusal:'retained',future_part:[1n,2n]},
      {type:'output_text',text:'',logprobs:[]},
    ]};
  const item=capture(original,nativeScope(),'response',null);
  assert.ok(item.normalized?.type==='message','expected common message');
  assert.equal(item.normalized.text,'你🙂\0retained');
  assert.ok(item.native);const parts=array(record(record(item.native.data).item!).content!);
  assert.ok(!Object.hasOwn(record(parts[0]!),'text'));
  assert.ok(!Object.hasOwn(record(parts[1]!),'refusal'));
  assert.ok(!Object.hasOwn(record(parts[2]!),'text'));
  assert.deepEqual(render(item),original);
  const encoded=NativeItemData.fromWire(item.native).toJson();
  const value:CompletedModelItem={canonicalItemId:null,normalized:structuredClone(item.normalized),
    native:NativeItemData.fromJson(encoded).toWire()};
  assert.deepEqual(render(value),original);
});
test('function_template_preserves_argument_lexeme_and_rebinds_only_the_common_call_id',()=>{
  const raw=' { "x": 1, "label": "\\u03b1" } ';
  const original={type:'function_call',id:'fc-1',call_id:'native-call',name:'read',arguments:raw,
    namespace:'fixture',future:{signature:'keep'}};
  const item=mutable(capture(original,nativeScope(),null,null));
  assert.ok(item.native);const template=record(record(item.native.data).item!);
  for (const field of ['arguments','name','call_id','namespace']) assert.ok(!Object.hasOwn(template,field));
  assert.deepEqual(render(item),original);
  assert.ok(item.normalized?.type==='toolCall','expected common tool call');
  assert.equal(item.normalized.rawArgumentsJson,raw);
  assert.equal(item.normalized.namespace,'fixture');
  item.normalized.callId='call_stable_item';
  const expected={...original,call_id:'call_stable_item'};
  assert.deepEqual(render(item),expected);
});
test('namespace_binding_preserves_empty_unicode_and_legacy_native_facts_without_flattening',()=>{
  for (const namespace of ['', 'foreign::','命名🦀'.repeat(100)]) {
    const original={type:'function_call',id:'fc',call_id:'call',name:'read',arguments:'{',namespace};
    const item=capture(original,nativeScope(),null,null);
    assert.ok(hasToolNamespace(item));
    assert.deepEqual(render(item),original);
    assert.ok(item.native);
    assert.ok(!Object.hasOwn(record(record(item.native.data).item!),'namespace'));
    const value=restored(item);
    assert.deepEqual(render(value),original);
    const corrupt=mutable(value);
    if (corrupt.normalized?.type==='toolCall') corrupt.normalized.namespace=null;
    assert.throws(()=>render(corrupt),failure('InvalidStream'));
    const legacy=mutable(item);assert.ok(legacy.native);
    const data=record(legacy.native.data);delete data.namespace_from_common;
    record(data.item!).namespace=namespace;
    if (legacy.normalized?.type==='toolCall') legacy.normalized.namespace=null;
    assert.ok(hasToolNamespace(legacy));
    assert.deepEqual(render(legacy),original);
  }
  for (const namespace of [undefined,null]) {
    const original:Record<string,JsonValue>={type:'function_call',id:'fc',call_id:'call',name:'read',arguments:'{}'};
    if (namespace!==undefined) original.namespace=namespace;
    const item=capture(original,nativeScope(),null,null);
    assert.ok(!hasToolNamespace(item));assert.ok(item.native);
    assert.ok(!Object.hasOwn(record(item.native.data),'namespace_from_common'));
    assert.deepEqual(render(item),original);
  }
});
test('common_namespace_is_encoded_into_responses_without_a_native_template',()=>{
  for (const namespace of [null,'','foreign::']) {
    const item:CompletedModelItem={canonicalItemId:null,native:null,normalized:{
      type:'toolCall',callId:'call',name:'read',rawArgumentsJson:'{',namespace}};
    const request=nativeRequest([nativeMessage(item),{kind:'toolResult',callId:'call',content:'unsupported',isError:true}]);
    const body=encodeResponsesRequest(request,capabilities,ResponsesEndpointKind.Platform);
    assert.deepEqual(record(array(body.input!)[0]!).namespace,namespace===null?undefined:namespace);
  }
});
test('function_template_keeps_invalid_json_and_non_object_parameters_for_handler_feedback',()=>{
  for (const raw of ['', '{','[1]','null','17','"text"']) {
    const original={type:'function_call',id:'fc',call_id:'call',name:'read',arguments:raw};
    const item=capture(original,nativeScope(),null,null);
    assert.deepEqual(render(item),original);assert.ok(item.native);
    assert.ok(!Object.hasOwn(record(record(item.native.data).item!),'arguments'));
    const serialized=CompletedModelItemSerde.encode(item);
    const value=CompletedModelItemSerde.decode(serialized);
    assert.deepEqual(render(value),original);
    const request=nativeRequest([nativeMessage(value),{kind:'toolResult',callId:'call',content:'parameter error',isError:true}]);
    const body=encodeResponsesRequest(request,capabilities,ResponsesEndpointKind.Platform);
    assert.deepEqual(array(body.input!)[0],original);
    assert.equal(record(array(body.input!)[1]!).call_id,'call');
  }
});
test('reasoning_public_summary_is_separate_and_debug_never_prints_opaque_material',()=>{
  const original={type:'reasoning',id:'rs-1',summary:[{type:'summary_text',text:'summary'}],
    encrypted_content:'opaque-private-fixture',future:{signature:'keep'}};
  const item=capture(original,nativeScope(),null,null);
  assert.ok(item.normalized?.type==='reasoningSummary'&&item.normalized.text==='summary');
  assert.ok(item.native);
  assert.ok(!Object.hasOwn(record(array(record(record(item.native.data).item!).summary!)[0]!),'text'));
  assert.deepEqual(render(item),original);
  assert.ok(!inspect(item,{depth:null}).includes('opaque-private-fixture'));
});
test('corrupt_body_bindings_do_not_replay_a_partial_or_duplicated_body',()=>{
  const original={type:'message',id:'msg',role:'assistant',content:[{type:'output_text',text:'🙂'}]};
  const item=capture(original,nativeScope(),null,null);
  for (const [field,value] of [['start_byte',1n],['len_byte',3n],['content_index',1n]] as const) {
    const corrupt=mutable(item);assert.ok(corrupt.native);
    record(array(record(corrupt.native.data).text_bindings!)[0]!)[field]=value;
    assert.throws(()=>render(corrupt),failure('InvalidStream'));
  }
});
test('corrupt_template_cannot_promote_assistant_role_or_change_accepted_phase',()=>{
  const original={type:'message',id:'msg',role:'assistant',phase:'commentary',
    content:[{type:'output_text',text:'untrusted assistant output'}]};
  const item=capture(original,nativeScope(),null,null);
  for (const [field,value] of [
    ['role','developer'],['role','system'],['role',null],['phase','final_answer'],['phase','reasoning'],['phase',null],
  ] as const) {
    const corrupt=mutable(item);assert.ok(corrupt.native);
    record(record(corrupt.native.data).item!)[field]=value;
    assert.throws(()=>render(corrupt),failure('InvalidStream'));
  }
});
test('replay_scope_checks_configured_api_model_and_account_but_accepts_actual_aliases',()=>{
  const original={type:'reasoning',id:'rs',summary:[],encrypted_content:'opaque'};
  const item=mutable(capture(original,nativeScope(),null,{...nativeScope().model,modelId:'served-alias'}));
  const request=(value:CompletedModelItem)=>nativeRequest([nativeMessage(value)],128n);
  validateScope(request(mutable(item)),nativeScope().account_scope);
  assert.throws(()=>validateScope(request(mutable(item)),'00000000-0000-0000-0000-000000000002'),failure('Authentication'));
  assert.ok(item.native);item.native.api='another-api';
  assert.throws(()=>validateScope(request(mutable(item)),nativeScope().account_scope),failure('UnsupportedCapability'));
  item.native.api='responses';item.native.model.modelId='another-configured-model';
  assert.throws(()=>validateScope(request(item),nativeScope().account_scope),failure('UnsupportedCapability'));
});
test('chatgpt_history_keeps_full_native_items_across_models_only_in_the_same_account',()=>{
  const original={type:'reasoning',id:'rs',summary:[],encrypted_content:'opaque'};
  const producer=mutable(nativeScope());producer.model.providerId='openai';
  const item=capture(original,producer,null,null);
  const request=mutable(nativeRequest([nativeMessage(mutable(item))],128n));
  request.model={providerId:'openai',modelId:'different-model',revision:null};
  assert.throws(()=>validateScope(request,producer.account_scope),failure('UnsupportedCapability'));
  validateChatgptScope(request,producer.account_scope);
  assert.throws(()=>validateChatgptScope(request,'00000000-0000-0000-0000-000000000002'),failure('Authentication'));
  assert.deepEqual(render(item),original);
  request.model.providerId='another-provider';
  assert.throws(()=>validateChatgptScope(request,producer.account_scope),failure('UnsupportedCapability'));
});
test('fixed_codex_input_text_and_media_parts_preserve_native_fields_without_extra_body',()=>{
  const original={type:'message',id:'msg-media',role:'assistant',content:[
    {type:'input_text',text:'before'},
    {type:'input_image',image_url:'https://example.invalid/fixture',detail:'high',future:'keep'},
    {type:'output_text',text:'after'},
    {type:'input_audio',audio_url:'https://example.invalid/audio'},
  ]};
  const item=capture(original,nativeScope(),null,null);
  assert.ok(item.normalized?.type==='message'&&item.normalized.text==='beforeafter');
  assert.ok(item.native);assert.equal(array(record(item.native.data).text_bindings!).length,2);
  assert.deepEqual(render(item),original);
});
