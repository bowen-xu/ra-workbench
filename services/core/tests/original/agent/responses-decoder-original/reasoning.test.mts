// Original responses_decoder/tests/reasoning.rs three complete i64/buffer/final-truth regressions.
import test from 'node:test';
import assert from 'node:assert/strict';
import {ModelError,ResponseAssembler,type ModelStreamEvent} from '@research-assistant/agent-core/model';
import {render} from '../../../../src/agent/model/responses-native.mts';
import {ResponsesDecoder,nativeScope,decoder,start,done,completed,pushAll,wire} from './fixture.mts';
const I64_MIN=-(1n<<63n),I64_MAX=(1n<<63n)-1n;
test('default_reasoning_path_preserves_interleaved_i64_parts_ignores_duplicate_done_and_keeps_final_truth',()=>{
  const value=decoder(),response=ResponseAssembler.new({textBytes:4096n,argumentBytes:1024n,toolCalls:2n});
  pushAll(response,start(value));
  assert.deepEqual(value.decode(wire({type:'response.reasoning_summary_text.delta',summary_index:I64_MAX,delta:'orphan'})),[]);
  const added={type:'response.output_item.added',item:{type:'reasoning',id:'rs',summary:[]}};
  const events=value.decode(wire(added));
  for(const [index,text] of [[I64_MIN,'A1你'],[I64_MAX,'B🦀'],[I64_MIN,'A2']] as const) {
    events.push(...value.decode(wire({type:'response.reasoning_summary_part.added',summary_index:index})));
    events.push(...value.decode(wire({type:'response.reasoning_summary_text.delta',summary_index:index,delta:text})));
  }
  assert.ok(events.some(event=>event.kind==='reasoningSummaryDelta'&&event.summaryIndex===String(I64_MAX)));
  assert.deepEqual(value.decode(wire({type:'response.reasoning_summary_text.done',item_id:'rs',summary_index:0n,text:'duplicate must not append'})),[]);
  const original={type:'reasoning',id:'rs',summary:[{type:'summary_text',text:'corrected你'},{type:'summary_text',text:'🙂'}],encrypted_content:'opaque-fixture'};
  events.push(...value.decode(done(original)));
  assert.deepEqual(value.decode(wire({type:'response.reasoning_summary_text.delta',summary_index:0n,delta:'late'})),[]);
  events.push(...value.decode(completed([])));pushAll(response,events);
  const item=response.completedItems()[0];assert.ok(item);assert.deepEqual(render(item),original);
  const result=response.finish();assert.equal(result.text,'');assert.equal(result.output.length,1);
  assert.ok(result.output[0]?.type==='reasoningSummary'&&result.output[0].text==='corrected你🙂'&&result.output[0].parts.length===2);
});
test('duplicate_empty_progress_does_not_grow_preidentity_buffers_but_unique_parts_are_bounded',()=>{
  const make=()=>ResponsesDecoder.new(nativeScope(),1024n,2n);
  const added=wire({type:'response.output_item.added',item:{type:'reasoning',id:'rs',summary:[]}});
  const value=make();assert.deepEqual(value.decode(added),[]);
  for(let i=0;i<5000;i++)for(const event of [
    {type:'response.reasoning_summary_part.added',summary_index:I64_MAX},
    {type:'response.reasoning_summary_text.delta',summary_index:I64_MAX,delta:''},
  ]) assert.deepEqual(value.decode(wire(event)),[]);
  value.decode(done({type:'reasoning',id:'rs',summary:[]}));
  const events=value.decode(completed([]));
  assert.equal(events.filter(event=>event.kind==='reasoningSummaryPartAdded').length,1);
  assert.equal(events.filter(event=>event.kind==='reasoningSummaryDelta').length,0);
  const bounded=make();bounded.decode(added);let error:unknown=null;
  for(let index=0n;index<1024n;index++) {
    try {bounded.decode(wire({type:'response.reasoning_summary_part.added',summary_index:index}));}
    catch(cause) {error=cause;break;}
  }
  assert.ok(error instanceof ModelError);assert.equal(error.code,'BudgetExceeded');
});
test('sparse_reasoning_done_before_any_response_identity_is_released_after_start_without_invented_metadata',()=>{
  const scope=nativeScope(),value=decoder();
  const original={type:'reasoning',id:'rs-sparse',summary:[{type:'summary_text',text:'你🙂'}],encrypted_content:'opaque-fixture'};
  assert.deepEqual(value.decode(done(original)),[]);
  const events=value.decode(wire({type:'response.completed',response:{id:'only-terminal-id'}}));
  assert.ok(events[0]?.kind==='startedWithoutModel'&&events[0].responseId==='only-terminal-id');
  const event=events.find(event=>event.kind==='outputItemDone');assert.ok(event?.kind==='outputItemDone');
  assert.ok(event.item.native);assert.equal(event.item.native.response_id,null);assert.equal(event.item.native.actual_model,null);
  assert.deepEqual(render(event.item),original);
  const response=ResponseAssembler.new({textBytes:4096n,argumentBytes:1024n,toolCalls:2n}).withRequestedModel(scope.model);
  pushAll(response,events);const result=response.finish();assert.ok(!result.actualModelObserved&&result.text==='');
  assert.equal(result.output.length,1);assert.ok(result.output[0]?.type==='reasoningSummary'&&result.output[0].text==='你🙂');
});
