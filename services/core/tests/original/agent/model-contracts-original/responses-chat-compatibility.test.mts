// Original model/responses_chat_compatibility/tests.rs: nine complete tests, c54f796.
import test from 'node:test';
import assert from 'node:assert/strict';
import {ModelError,CompletedModelItemSerde,type CompletedModelItem,type ModelOutputItem} from '@research-assistant/agent-core/model';
import {writeShape} from '@research-assistant/workbench-backend-sdk/serde';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {validate,plainMessage,knownTemplate} from '../../../../src/agent/model/responses-chat-compatibility.mts';
import {capture,render} from '../../../../src/agent/model/responses-native.mts';
import {mutable,nativeScope,record,array} from './fixture.mts';

const captured=(original:JsonValue)=>mutable(capture(original,nativeScope(),null,null));
const message=(parts:JsonValue):Record<string,JsonValue>=>({type:'message',id:'message',role:'assistant',content:parts});
const call=():Record<string,JsonValue>=>({type:'function_call',id:'tool',call_id:'call',name:'read',arguments:' { invalid raw JSON\n'});
function unchanged(item:CompletedModelItem,expected:string|null):void {
  const before=writeShape(CompletedModelItemSerde.shape,item);
  if (expected===null) validate(item);
  else assert.throws(()=>validate(item),(error:unknown)=>error instanceof ModelError&&error.code===expected);
  assert.deepEqual(writeShape(CompletedModelItemSerde.shape,item),before);
}
test('common_history_keeps_existing_text_and_raw_intent_projection',()=>{
  const values:ModelOutputItem[]=[
    {type:'message',itemId:'plain',text:'Plain refusal words remain ordinary legacy text.',phase:null},
    {type:'toolCall',callId:'call',name:'read',rawArgumentsJson:' { invalid raw JSON\n',namespace:null},
  ];
  for (const normalized of values) unchanged({canonicalItemId:null,normalized,native:null},null);
});
test('proven_text_and_flat_tool_records_are_compatible_without_rewriting',()=>{
  const original=message([
    {type:'input_text',text:'中文\u0000',annotations:[]},
    {type:'output_text',text:'é🙂',logprobs:null},
  ]);
  original.phase='commentary';original.status='completed';
  for (const value of [original,call()]) {
    const item=captured(structuredClone(value));
    unchanged(item,null);
    assert.deepEqual(render(item),value);
  }
});
test('native_media_and_refusal_never_fall_back_to_readable_text_subset',()=>{
  for (const part of [
    {type:'input_image',image_url:'fixture://image',detail:'high'},
    {type:'input_audio',audio_url:'fixture://audio'},
    {type:'refusal',refusal:'declined'},
  ]) for (const prefix of [false,true]) {
    const parts:JsonValue[]=[];
    if (prefix) parts.push({type:'output_text',text:'readable prefix'});
    parts.push(structuredClone(part));
    unchanged(captured(message(parts)),'UnsupportedCapability');
  }
});
test('material_not_proven_representable_is_rejected_at_every_native_layer',()=>{
  const plain=message([{type:'output_text',text:'readable'}]);
  const cases:CompletedModelItem[]=[];
  const mutations:readonly(readonly[string,JsonValue])[]=[
    ['/unrecognized_semantics','retained'],
    ['/status',{semantic:'status'}],
    ['/content/0/unrecognized_semantics',{retained:true}],
    ['/content/0/annotations',[{type:'citation',url:'fixture://source'}]],
    ['/content/0/logprobs',[{token:'readable',logprob:-1n}]],
  ];
  for (const [pointer,value] of mutations) {
    const original=structuredClone(plain);
    const separator=pointer.lastIndexOf('/'),parent=pointer.slice(0,separator),field=pointer.slice(separator+1);
    let target:JsonValue=original;
    for (const segment of parent.split('/').slice(1)) {
      target=Array.isArray(target)?target[Number(segment)]!:record(target)[segment]!;
    }
    record(target)[field]=value;
    cases.push(captured(original));
  }
  const envelopeExtra=captured(structuredClone(plain));assert.ok(envelopeExtra.native);
  envelopeExtra.native.extra.future_semantics=true;cases.push(envelopeExtra);
  const templateExtra=captured(structuredClone(plain));assert.ok(templateExtra.native);
  record(templateExtra.native.data).future_semantics=true;cases.push(templateExtra);
  const bindingExtra=captured(plain);assert.ok(bindingExtra.native);
  record(array(record(bindingExtra.native.data).text_bindings!)[0]!).future_semantics=true;cases.push(bindingExtra);
  const toolExtra=call();toolExtra.future_semantics='retained';cases.push(captured(toolExtra));
  for (const item of cases) unchanged(item,'UnsupportedCapability');
});
test('opaque_native_items_and_unknown_adapters_are_not_projected',()=>{
  const reasoning=captured({type:'reasoning',id:'reasoning',summary:[],encrypted_content:'synthetic-opaque'});
  unchanged(reasoning,'UnsupportedCapability');
  for (const field of ['api','item_type']) {
    const item=captured(call());assert.ok(item.native);
    if (field==='api') item.native.api='future-api';
    else item.native.item_type='future-item';
    unchanged(item,'UnsupportedCapability');
  }
});
test('namespace_is_rejected_in_common_new_native_and_legacy_native_forms',()=>{
  for (const namespace of ['', 'foreign']) {
    const original=call();original.namespace=namespace;
    const native=captured(original);
    unchanged(native,'UnsupportedCapability');
    const common=mutable(native);common.native=null;
    unchanged(common,'UnsupportedCapability');
    const legacy=native;
    assert.ok(legacy.normalized?.type==='toolCall','fixture tool intent');
    legacy.normalized.namespace=null;
    assert.ok(legacy.native);const data=record(legacy.native.data);
    delete data.namespace_from_common;
    record(data.item!).namespace=namespace;
    unchanged(legacy,'UnsupportedCapability');
  }
});
test('corrupt_known_bindings_and_identity_remain_invalid_streams',()=>{
  const plain=captured(message([{type:'output_text',text:'中文'}]));
  const mutations:readonly(readonly[string,JsonValue])[]=[
    ['content_index',1n],['start_byte',1n],['len_byte',1n],['field','refusal'],
  ];
  for (const [field,value] of mutations) {
    const item=mutable(plain);assert.ok(item.native);
    record(array(record(item.native.data).text_bindings!)[0]!)[field]=value;
    unchanged(item,'InvalidStream');
  }
  for (const [field,value] of [['role','developer'],['phase','commentary']] as const) {
    const item=mutable(plain);assert.ok(item.native);
    record(record(item.native.data).item!)[field]=value;
    unchanged(item,'InvalidStream');
  }
});
test('text_compatibility_proof_matches_every_part_and_the_complete_common_body',()=>{
  const original=message([
    {type:'input_text',text:'中'},
    {type:'output_text',text:'文🙂\u0000'},
    {type:'output_text',text:''},
  ]);
  assert.ok(plainMessage(original,'中文🙂\u0000'));
  for (const common of ['', '中文','中文🙂','中文🙂\u0000extra','中A🙂\u0000']) assert.ok(!plainMessage(original,common));
  assert.ok(!plainMessage(message([]),'extra'));
  const item=captured(original);
  assert.ok(item.normalized?.type==='message','fixture message');
  item.normalized.text='中A';
  unchanged(item,'InvalidStream');
});
test('known_template_keys_do_not_hide_malformed_or_unused_material',()=>{
  for (const original of [message([]),call()]) {
    const baseline=captured(original);
    for (const value of [{opaque:true},'opaque',1n,false]) {
      const item=mutable(baseline);assert.ok(item.native);
      record(item.native.data).text_bindings=value;
      assert.ok(!knownTemplate(item.native.data,item.native.item_type));
      unchanged(item,'InvalidStream');
    }
    for (const value of [{opaque:true},'opaque',1n,[],null]) {
      const item=mutable(baseline);assert.ok(item.native);
      record(item.native.data).namespace_from_common=value;
      assert.ok(!knownTemplate(item.native.data,item.native.item_type));
      unchanged(item,'InvalidStream');
    }
    // Absent/empty compatibility bindings differ from null; the native codec owns validity.
    const absent=mutable(baseline);assert.ok(absent.native);
    delete record(absent.native.data).text_bindings;
    unchanged(absent,null);
    const nullItem=mutable(baseline);assert.ok(nullItem.native);
    record(nullItem.native.data).text_bindings=null;
    unchanged(nullItem,'InvalidStream');
    const wrongUse=baseline;assert.ok(wrongUse.native);
    record(wrongUse.native.data).namespace_from_common=true;
    unchanged(wrongUse,'InvalidStream');
  }
  const item=captured(call());assert.ok(item.native);
  record(item.native.data).text_bindings=[{content_index:0n,field:'text',start_byte:0n,len_byte:0n}];
  assert.ok(!knownTemplate(item.native.data,item.native.item_type));
  unchanged(item,'InvalidStream');
});
