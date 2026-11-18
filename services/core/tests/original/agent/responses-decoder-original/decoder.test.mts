// Original responses_decoder/tests.rs ten original tests and all input/terminal vectors.
import test from 'node:test';
import assert from 'node:assert/strict';
import {ModelError} from '@research-assistant/agent-core/model';
import {render} from '../../../../src/agent/model/responses-native.mts';
import {ResponsesDecoder,nativeScope,decoder,start,done,completed,message,call,completedMessage,
  plainAssembler,pushAll,wire,failure} from './fixture.mts';

test('additive_progress_events_do_not_abort_text_or_authorize_tools',()=>{
  const value=decoder();start(value);
  for(const type of ['response.model_verification','response.reasoning_summary.started','response.custom_tool_call_input.delta']) {
    assert.deepEqual(value.decode(wire({type,delta:'not assistant text',name:'execute',arguments:'{}'})),[]);
  }
  value.decode(wire({type:'response.output_text.delta',item_id:'m1',delta:'Hello'}));
  assert.deepEqual(value.decode(wire({type:'response.output_text.annotation.added',item_id:'m1',annotation:{type:'future_annotation'}})),[]);
  const events=value.decode(done(message()));assert.equal(events.length,1);assert.equal(completedMessage(events[0])?.itemId,'m1');
  assert.ok(value.decode(completed([message()])).some(event=>event.kind==='completed'&&event.reason==='stop'&&event.endTurn===null));
  assert.deepEqual(value.takeCompletedOutput(),[message()]);
});
test('ignored_progress_cannot_replace_terminal_validation_or_hide_provider_errors',()=>{
  const value=decoder();start(value);
  value.decode(wire({type:'response.future_progress',response:{status:'completed'}}));
  assert.throws(()=>value.takeCompletedOutput(),failure('IncompleteStream'));
  assert.throws(()=>value.decode(wire({type:'response.failed',response:{error:{code:'rate_limit_exceeded'}}})),failure('RateLimited'));
});
test('sparse_terminal_preserves_done_order_without_requiring_output_indices',()=>{
  for(const indices of [[1n,0n],[0n,0n],[0n,2n]]) {
    const value=decoder();start(value);
    for(const [index,item] of [message(),call()].entries()) {
      const events=value.decode(wire({type:'response.output_item.done',output_index:indices[index]!,item}));
      assert.ok(!events.some(event=>event.kind==='completed'));
    }
    assert.ok(value.decode(completed([])).some(event=>event.kind==='completed'&&event.reason==='toolCalls'&&event.endTurn===null));
    assert.deepEqual(value.takeCompletedOutput(),[message(),call()]);
  }
  const unfinished=decoder();start(unfinished);
  unfinished.decode(wire({type:'response.output_item.added',item:{id:'unfinished',type:'message',role:'assistant',content:[]}}));
  assert.throws(()=>unfinished.decode(completed([])));
});
test('streams_text_once_and_retains_reasoning_for_native_replay',()=>{
  const value=decoder(),response=plainAssembler();pushAll(response,start(value));
  const reasoning={id:'reason1',type:'reasoning',summary:[],encrypted_content:'opaque-fixture'};
  for(const payload of [done(reasoning),wire({type:'response.output_text.delta',item_id:'m1',delta:'Hel'}),
    done(message()),done(call()),completed([reasoning,message(),call()])]) pushAll(response,value.decode(payload));
  const result=response.finish();assert.equal(result.text,'Hello');assert.equal(result.toolCalls.length,1);
  assert.equal(result.toolCalls[0]!.callId,'call1');assert.equal(result.usage.inputTokens,20n);
  assert.deepEqual(value.takeCompletedOutput(),[reasoning,message(),call()]);
});
test('incomplete_response_does_not_claim_a_successful_terminal',()=>{
  const value=decoder(),response=plainAssembler();pushAll(response,[...start(value),...value.decode(done(call()))]);
  assert.throws(()=>response.finish(),failure('IncompleteStream'));assert.throws(()=>value.takeCompletedOutput());
});
test('mismatch_duplicate_and_failure_poison_the_decoder',()=>{
  for(const payload of [wire({type:'response.completed',response:{id:'wrong'}}),wire({type:'response.failed'}),
    wire({type:'response.incomplete',response:{incomplete_details:{reason:'max_output_tokens'}}})]) {
    const value=decoder();start(value);assert.throws(()=>value.decode(payload));
    assert.throws(()=>value.takeCompletedOutput());assert.throws(()=>value.decode(completed([])));
  }
  const value=decoder();start(value);value.decode(done(call()));
  assert.throws(()=>value.decode(done(call())));assert.throws(()=>value.takeCompletedOutput());
});
test('enforces_retained_state_budget_and_accepts_unknown_tool_names',()=>{
  const value=ResponsesDecoder.new(nativeScope(),200n,2n);start(value);
  for(let index=0;index<10;index++) {
    try {value.decode(done({id:`reason${index}`,type:'reasoning',encrypted_content:'bounded'}));}
    catch(error) {assert.ok(error instanceof ModelError);assert.equal(error.code,'BudgetExceeded');return;}
  }
  assert.fail('retained output exceeded configured budget');
});
test('done_only_text_is_visible_and_canonical_correction_is_not_appended',()=>{
  const first=decoder();start(first);const events=first.decode(done(message()));
  assert.equal(events.length,3);
  assert.ok(events[0]?.kind==='assistantMessageStarted'&&events[0].itemId==='m1');
  assert.ok(events[1]?.kind==='assistantTextDelta'&&events[1].text==='Hello');assert.equal(events[2]?.kind,'outputItemDone');
  const second=decoder();start(second);second.decode(wire({type:'response.output_text.delta',item_id:'m1',delta:'Different'}));
  const corrected=second.decode(done(message()));assert.equal(corrected.length,1);
  assert.ok(completedMessage(corrected[0])?.itemId==='m1'&&completedMessage(corrected[0])?.text==='Hello');
  second.decode(completed([message()]));assert.deepEqual(second.takeCompletedOutput(),[message()]);
  const third=decoder();start(third);
  assert.throws(()=>third.decode(done({id:'unknown',type:'computer_call'})),failure('UnsupportedResponseType'));
});
test('terminal_output_cannot_reorder_already_admitted_parallel_calls',()=>{
  const value=decoder(),response=plainAssembler();pushAll(response,start(value));
  const first=call(),second={...call(),id:'f2',call_id:'call2'};
  for(const payload of [done(second),done(first),completed([first,second])]) pushAll(response,value.decode(payload));
  assert.deepEqual(response.finish().toolCalls.map(item=>item.callId),['call2','call1']);
});
test('native_done_is_owned_before_a_later_failure_and_over_budget_done_is_never_emitted',()=>{
  const value=decoder();start(value);
  const native={type:'reasoning',id:'rs-owned',encrypted_content:'owned-opaque',summary:[]};
  const events=value.decode(done(native));assert.equal(events.length,1);const event=events[0];
  assert.ok(event?.kind==='outputItemDone','reasoning done must be independently accepted');
  assert.ok(event.item.normalized?.type==='reasoningSummary'&&event.item.normalized.text===''&&event.item.normalized.parts.length===0);
  assert.throws(()=>value.decode(wire({type:'response.failed',response:{id:'r1',error:{code:'server_error'}}})));
  assert.deepEqual(render(event.item),native);
  const bounded=ResponsesDecoder.new(nativeScope(),200n,2n);start(bounded);
  assert.ok(Buffer.byteLength(done(native))<200);
  assert.throws(()=>bounded.decode(done(native)),failure('BudgetExceeded'));
});
