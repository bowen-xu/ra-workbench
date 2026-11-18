// Regression contracts from fixed Codex e363b08 sse/responses.rs fixtures.
// Copyright 2025 OpenAI. Adapted under Apache-2.0. Original Workbench c54f796.
import test from 'node:test';
import assert from 'node:assert/strict';
import {ModelError} from '@research-assistant/agent-core/model';
import {ResponsesDecoder,nativeScope,decoder,start,done,completed,message,call,completedMessage,completedCall,
  assembler,pushAll,wire,record,failure} from './fixture.mts';

test('fixed_codex_parses_items_and_completed_without_created_model_or_item_ids',()=>{
  const value=decoder(),response=assembler();
  for(const [text,phase] of [['Hello','commentary'],['World',null]]) {
    const item={type:'message',role:'assistant',content:[{type:'output_text',text:text!}]};
    if(phase!==null)record(item).phase=phase!;
    assert.deepEqual(value.decode(done(item)),[]);
  }
  assert.throws(()=>value.takeCompletedOutput());
  const events=value.decode(wire({type:'response.completed',response:{id:'resp1'}}));
  assert.ok(events[0]?.kind==='startedWithoutModel'&&events[0].responseId==='resp1');pushAll(response,events);
  const result=response.finish();assert.equal(result.responseId,'resp1');
  assert.equal(result.actualModel.modelId,'configured-fallback');assert.ok(!result.actualModelObserved);
  assert.equal(result.output.length,2);const first=result.output[0],last=result.output[1];
  assert.ok(first?.type==='message'&&last?.type==='message'&&first.itemId!==last.itemId
    &&first.text==='Hello'&&last.text==='World'&&first.phase==='commentary'&&last.phase===null);
  const retained=value.takeCompletedOutput();assert.ok(retained);
  for(const [index,normalized] of result.output.entries()) {
    assert.ok(normalized.type==='message','expected message');assert.equal(record(retained[index]!).id,normalized.itemId);
  }
});
test('completed_ignores_additive_status_like_fixed_codex',()=>{
  for(const status of ['in_progress','future-status',{vendor:'opaque'}]) {
    const value=decoder(),response=assembler();pushAll(response,value.decode(done(message())));
    pushAll(response,value.decode(wire({type:'response.completed',response:{id:'r1',status}})));
    const result=response.finish();assert.equal(result.responseId,'r1');
    assert.equal(result.output.length,1);assert.ok(result.output[0]?.type==='message'&&result.output[0].text==='Hello');
  }
});
test('missing_done_id_uses_active_item_and_preserves_its_phase',()=>{
  const value=decoder();value.decode(wire({type:'response.created',response:{id:'r1'}}));
  const added={...message(),phase:'commentary',content:[]};
  value.decode(wire({type:'response.output_item.added',item:added}));
  const delta=value.decode(wire({type:'response.output_text.delta',delta:'Hel'}));
  assert.equal(delta.length,1);assert.ok(delta[0]?.kind==='assistantTextDelta'&&delta[0].itemId==='m1'&&delta[0].text==='Hel');
  const item=message();delete item.id;const events=value.decode(done(item));
  assert.equal(events.length,2);assert.ok(events[0]?.kind==='assistantTextDelta'&&events[0].itemId==='m1'&&events[0].text==='lo'
    &&completedMessage(events[1])?.phase==='commentary');
  value.decode(wire({type:'response.completed',response:{id:'r1'}}));
  const retained=value.takeCompletedOutput();assert.ok(retained);
  assert.equal(record(retained[0]!).id,'m1');assert.equal(record(retained[0]!).phase,'commentary');
});
test('sparse_created_streams_done_immediately_and_late_model_is_observed_once',()=>{
  const value=decoder(),response=assembler();let events=value.decode(wire({type:'response.created',response:{id:'r1'}}));
  assert.equal(events.length,1);assert.equal(events[0]?.kind,'startedWithoutModel');pushAll(response,events);
  events=value.decode(done(message()));assert.ok(events.some(event=>completedMessage(event)!==null));pushAll(response,events);
  const progress=wire({type:'response.in_progress',response:{id:'r1',headers:{'x-OPENAI-model':['served-model']}}});
  events=value.decode(progress);assert.equal(events.length,1);assert.ok(events[0]?.kind==='modelIdentityObserved'&&events[0].model.modelId==='served-model');
  pushAll(response,events);assert.deepEqual(value.decode(progress),[]);
  pushAll(response,value.decode(wire({type:'response.completed',response:{id:'r1'}})));
  const result=response.finish();assert.ok(result.actualModelObserved);assert.equal(result.actualModel.modelId,'served-model');
});
test('fixed_codex_created_response_headers_observe_model_without_body_model',()=>{
  const value=decoder();const events=value.decode(wire({type:'response.created',response:{id:'r1',headers:{'OpenAI-Model':'served-model'}}}));
  assert.equal(events.length,1);assert.ok(events[0]?.kind==='started'&&events[0].actualModel.modelId==='served-model');
  value.decode(wire({type:'response.completed',response:{id:'r1'}}));
});
test('fixed_codex_body_model_alias_is_not_an_observed_server_model',()=>{
  const value=decoder(),response=assembler();const events=value.decode(wire({type:'response.created',response:{id:'r1',model:'requested-alias'}}));
  assert.equal(events.length,1);assert.equal(events[0]?.kind,'startedWithoutModel');pushAll(response,events);
  assert.deepEqual(value.decode(wire({type:'response.in_progress',response:{id:'r1',model:'another-alias'}})),[]);
  pushAll(response,value.decode(done(message())));
  pushAll(response,value.decode(wire({type:'response.completed',response:{id:'r1',model:'terminal-alias'}})));
  const result=response.finish();assert.ok(!result.actualModelObserved);assert.equal(result.actualModel.modelId,'configured-fallback');
});
test('server_header_precedes_body_alias_and_later_header_observations_can_change',()=>{
  const value=decoder(),response=assembler();const initial=value.decode(wire({type:'response.created',
    headers:{'OpenAI-Model':'top-level-fallback'},response:{id:'r1',model:'requested-alias',headers:{'OpenAI-Model':'served-v1'}}}));
  assert.equal(initial.length,1);assert.ok(initial[0]?.kind==='started'&&initial[0].actualModel.modelId==='served-v1');pushAll(response,initial);
  pushAll(response,value.decode(done(message())));
  for(const [event,model] of [
    [{type:'response.in_progress',response:{id:'r1',model:'body-alias',headers:{'x-openai-model':['served-v2']}}},'served-v2'],
    [{type:'response.metadata',headers:{'OpenAI-Model':'served-v3'}},'served-v3'],
  ] as const) {
    const encoded=wire(event),events=value.decode(encoded);assert.equal(events.length,1);
    assert.ok(events[0]?.kind==='modelIdentityObserved'&&events[0].model.modelId===model);pushAll(response,events);
    assert.deepEqual(value.decode(encoded),[]);
  }
  pushAll(response,value.decode(wire({type:'response.completed',response:{id:'r1',model:'requested-alias'}})));
  const result=response.finish();assert.ok(result.actualModelObserved);assert.equal(result.actualModel.modelId,'served-v3');
});
test('http_server_model_waits_for_real_response_id_and_accepts_later_sse_update',()=>{
  // The original fixture supplies header observations directly; it performs no HTTP request.
  const value=decoder().withServerModel('http-served-v1'),response=assembler();
  assert.deepEqual(value.decode(wire({type:'response.created',response:{model:'requested-alias'}})),[]);
  assert.deepEqual(value.decode(done(message())),[]);
  let events=value.decode(wire({type:'response.in_progress',response:{id:'real-response-id',model:'body-alias'}}));
  assert.ok(events[0]?.kind==='started'&&events[0].responseId==='real-response-id'&&events[0].actualModel.modelId==='http-served-v1');
  pushAll(response,events);
  events=value.decode(wire({type:'response.metadata',headers:{'OpenAI-Model':'sse-served-v2'}}));
  assert.equal(events.length,1);assert.ok(events[0]?.kind==='modelIdentityObserved'&&events[0].model.modelId==='sse-served-v2');pushAll(response,events);
  pushAll(response,value.decode(wire({type:'response.completed',response:{id:'real-response-id',model:'requested-alias'}})));
  const result=response.finish();assert.ok(result.actualModelObserved);assert.equal(result.actualModel.modelId,'sse-served-v2');
});
test('complete_tool_item_uses_active_identity_before_sparse_terminal_arrives',()=>{
  const value=decoder();value.decode(wire({type:'response.created',response:{id:'r1'}}));
  const added={type:'function_call',id:'fc_active',call_id:'call1',name:'read',arguments:''};
  assert.deepEqual(value.decode(wire({type:'response.output_item.added',item:added})),[]);
  const complete=call();delete complete.id;const events=value.decode(done(complete));assert.equal(events.length,1);
  assert.ok(completedCall(events[0])?.callId==='call1'&&completedCall(events[0])?.rawArgumentsJson==='{}');
  assert.throws(()=>value.takeCompletedOutput());value.decode(wire({type:'response.completed',response:{id:'r1'}}));
  const output=value.takeCompletedOutput();assert.ok(output);assert.equal(record(output[0]!).id,'fc_active');
});
test('terminal_snapshot_cannot_replace_authoritative_done_items_or_native_phase',()=>{
  const value=decoder();start(value);const item={...message(),phase:'commentary'};value.decode(done(item));
  const snapshot={...item,annotations:[{type:'future_metadata'}]};
  const events=value.decode(completed([snapshot,call()]));
  assert.ok(!events.some(event=>event.kind==='outputItemDone'||event.kind==='outputOrder'));
  assert.deepEqual(value.takeCompletedOutput(),[item]);
});
test('explicit_identity_conflicts_and_unattributable_done_are_rejected',()=>{
  for(const event of [
    {type:'response.in_progress',response:{id:'other'}},
    {type:'response.completed',response:{id:'r1'},response_id:'other'},
    {type:'response.completed',response:{}},
  ]) {const value=decoder();start(value);assert.throws(()=>value.decode(wire(event)),failure('InvalidStream'));}
  for(const explicitId of [null,'wrong']) {
    const value=decoder();start(value);value.decode(wire({type:'response.output_item.added',item:message()}));
    const item=explicitId!==null?message():call();if(explicitId!==null)item.id=explicitId;else delete item.id;
    assert.throws(()=>value.decode(done(item)),failure('InvalidStream'));
  }
  const value=decoder();start(value);value.decode(wire({type:'response.output_item.added',item:message()}));
  const changedKind={...call(),id:'m1'};assert.throws(()=>value.decode(done(changedKind)),failure('InvalidStream'));
});
test('explicit_parallel_done_keeps_its_own_pending_identity',()=>{
  const value=decoder();start(value);const first=call(),second={...call(),id:'f2',call_id:'call2'};
  for(const item of [first,second])value.decode(wire({type:'response.output_item.added',item}));
  value.decode(done(first));value.decode(done(second));value.decode(wire({type:'response.completed',response:{id:'r1'}}));
  assert.deepEqual(value.takeCompletedOutput(),[first,second]);
});
test('refusal_truncation_and_pre_identity_buffer_keep_existing_error_boundaries',()=>{
  const value=decoder();start(value);
  const refusal={id:'m1',type:'message',role:'assistant',content:[{type:'refusal',refusal:'Cannot comply'}]};
  const events=value.decode(done(refusal));assert.ok(events.some(event=>event.kind==='assistantTextDelta'&&event.text==='Cannot comply'));
  assert.throws(()=>value.decode(wire({type:'response.incomplete',response:{incomplete_details:{reason:'content_filter'}}})),failure('Filtered'));
  const bounded=ResponsesDecoder.new(nativeScope(),250n,2n);let exceeded=false;
  for(let index=0;index<10;index++) {
    const event=done({type:'reasoning',id:`r${index}`,encrypted_content:'bounded'});
    try {assert.deepEqual(bounded.decode(event),[]);}
    catch(error) {assert.ok(error instanceof ModelError);assert.equal(error.code,'BudgetExceeded');exceeded=true;break;}
  }
  assert.ok(exceeded);assert.throws(()=>bounded.takeCompletedOutput());
});
