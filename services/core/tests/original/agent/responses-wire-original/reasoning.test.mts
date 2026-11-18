// Original model/responses_native/tests/reasoning.rs, four complete original tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import {CompletedModelItemSerde,validateCompletedModelItem,type CompletedModelItem} from '@research-assistant/agent-core/model';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {capture,render} from '../../../../src/agent/model/responses-native.mts';
import {validate} from '../../../../src/agent/model/responses-chat-compatibility.mts';
import {encodeResponsesRequest,ResponsesEndpointKind} from '../../../../src/agent/model/responses-request.mts';
import {nativeScope,mutable,record,array,failure,nativeRequest,nativeMessage} from './fixture.mts';

test('reasoning_binding_flag_cannot_be_ignored_by_message_or_function_templates',()=>{
  for (const original of [
    {type:'message',id:'msg',role:'assistant',content:[{type:'output_text',text:'body'}]},
    {type:'function_call',id:'fc',call_id:'call',name:'read',arguments:'{}'},
  ]) {
    const item=mutable(capture(original,nativeScope(),null,null));assert.ok(item.native);
    record(item.native.data).summary_from_common=true;
    assert.throws(()=>render(item),failure('InvalidStream'));
  }
});
test('public_parts_have_one_utf8_body_and_exact_reversible_native_bindings',()=>{
  const original={type:'reasoning',id:'rs',summary:[
    {type:'summary_text',text:'第一',future:1n},{type:'summary_text',text:''},{type:'summary_text',text:'🙂'},
  ],encrypted_content:'opaque-fixture',content:[{type:'reasoning_text',text:'raw-private-fixture'}],future:{proof:true}};
  const item=capture(original,nativeScope(),null,null);
  assert.ok(item.normalized?.type==='reasoningSummary','public summary');
  const summary=item.normalized;
  assert.equal(summary.text,'第一🙂');
  assert.deepEqual(summary.parts.map(part=>[part.index,part.startByte,part.lenByte]),[
    ['0',0n,6n],['1',6n,0n],['2',6n,4n],
  ]);
  assert.ok(item.native);const native=record(item.native.data);
  assert.equal(native.summary_from_common,true);
  assert.ok(array(record(native.item!).summary!).every(part=>!Object.hasOwn(record(part),'text')));
  assert.equal(record(array(record(native.item!).content!)[0]!).text,'raw-private-fixture');
  assert.deepEqual(render(item),original);
  const restored=CompletedModelItemSerde.decode(CompletedModelItemSerde.encode(item));
  assert.deepEqual(render(restored),original);
  for (const corruptIndex of ['-1','9007199254740993']) {
    const corrupt=mutable(item);assert.ok(corrupt.normalized?.type==='reasoningSummary');
    corrupt.normalized.parts[0]!.index=corruptIndex;
    validateCompletedModelItem(corrupt); // Common indexes are provider-neutral.
    assert.throws(()=>render(corrupt),failure('InvalidStream'));
  }
});
test('unknown_summary_arrays_remain_whole_native_and_old_native_only_records_replay_unchanged',()=>{
  const values:JsonValue[]=[
    [{type:'summary_text',text:'readable'},{type:'future_summary',text:'unknown'}],
    [{type:'summary_text',text:17n}],null,{future:true},
  ];
  for (const summary of values) {
    const original={type:'reasoning',id:'rs',summary,encrypted_content:'opaque-fixture'};
    const item=capture(original,nativeScope(),null,null);
    assert.ok(item.normalized?.type==='reasoningSummary'&&item.normalized.text===''&&item.normalized.parts.length===0);
    assert.ok(item.native);assert.ok(!Object.hasOwn(record(item.native.data),'summary_from_common'));
    assert.deepEqual(render(item),original);
  }
  const original={type:'reasoning',id:'rs',summary:[{type:'summary_text',text:'legacy public body'}],encrypted_content:'opaque-fixture'};
  const legacy=mutable(capture(original,nativeScope(),null,null));legacy.normalized=null;
  assert.ok(legacy.native);legacy.native.data={item:original,text_bindings:[]};
  assert.deepEqual(render(legacy),original);
});
test('chat_rejects_public_reasoning_with_or_without_native_and_responses_replays_the_original',()=>{
  const original={type:'reasoning',id:'rs',summary:[{type:'summary_text',text:'public你'}],encrypted_content:'opaque-fixture'};
  const originalItem=capture(original,nativeScope(),null,null);
  for (const native of [true,false]) {
    const item=mutable(originalItem);if (!native) item.native=null;
    assert.throws(()=>validate(item),failure('UnsupportedCapability'));
    const request=nativeRequest([nativeMessage(item)]);
    const body=encodeResponsesRequest(request,{vision:false,tools:false,parallelTools:false,reasoningEfforts:[]},ResponsesEndpointKind.Platform);
    assert.deepEqual(record(array(body.input!)[0]!).summary,original.summary);
    if (native) assert.deepEqual(array(body.input!)[0],original);
  }
});
