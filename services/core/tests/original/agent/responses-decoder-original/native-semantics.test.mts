// Original responses_decoder/tests/native_semantics.rs: all seven original tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {decoder,start,done,completed,message,call,completedMessage,plainAssembler,pushAll,wire,parse,record,array,failure} from './fixture.mts';

function assemble(items:JsonValue[],endTurn:JsonValue|undefined) {
  const value=decoder(),response=plainAssembler();pushAll(response,start(value));
  for(const item of items)pushAll(response,value.decode(done(item)));
  const terminal=record(parse(completed(items)));
  if(endTurn!==undefined)record(terminal.response!).end_turn=endTurn;
  pushAll(response,value.decode(wire(terminal)));return response.finish();
}
test('optional_codex_end_turn_reaches_shared_response_without_guessing',()=>{
  for(const value of [undefined,null,true,false])assert.equal(assemble([message()],value).endTurn,typeof value==='boolean'?value:null);
  for(const invalid of ['false',0n,{}])assert.throws(()=>assemble([message()],invalid),failure('InvalidStream'));
});
test('independent_message_phases_and_text_tool_order_survive_one_response',()=>{
  const first={...message(),phase:'commentary'},last:Record<string,JsonValue>={...message(),id:'m2',phase:'final_answer'};
  record(array(last.content!)[0]!).text='Finished';
  const response=assemble([first,call(),last],true),items=response.output;
  assert.equal(items.length,3);
  const a=items[0],b=items[1],c=items[2];
  assert.ok(a?.type==='message'&&a.itemId==='m1'&&a.text==='Hello'&&a.phase==='commentary'
    &&b?.type==='toolCall'&&b.callId==='call1'&&c?.type==='message'&&c.itemId==='m2'&&c.text==='Finished'&&c.phase==='finalAnswer');
  const unknown=assemble([message()],undefined);
  assert.equal(unknown.output.length,1);assert.ok(unknown.output[0]?.type==='message'&&unknown.output[0].phase===null);
});
test('added_phase_and_late_done_phase_are_preserved_without_duplicate_text',()=>{
  const value=decoder();start(value);const item={...message(),phase:'commentary'},added={...item,content:[]};
  let events=value.decode(wire({type:'response.output_item.added',item:added}));
  assert.equal(events.length,1);assert.ok(events[0]?.kind==='assistantMessageStarted'&&events[0].phase==='commentary');
  events=value.decode(wire({type:'response.output_text.delta',item_id:'m1',delta:'Hello'}));
  assert.equal(events.length,1);assert.ok(events[0]?.kind==='assistantTextDelta'&&events[0].text==='Hello');
  events=value.decode(done(item));assert.equal(events.length,1);assert.equal(completedMessage(events[0])?.phase,'commentary');
});
test('unknown_native_phase_is_rejected',()=>{
  for(const phase of ['reasoning','finalAnswer',true]) {
    const item={...message(),phase};assert.throws(()=>assemble([item],undefined),failure('InvalidStream'));
  }
});
test('authoritative_done_corrects_streamed_text_and_known_phase_in_one_item',()=>{
  const value=decoder(),response=plainAssembler();pushAll(response,start(value));
  const item={...message(),phase:'commentary',content:[]};
  pushAll(response,value.decode(wire({type:'response.output_item.added',item})));
  pushAll(response,value.decode(wire({type:'response.output_text.delta',item_id:'m1',delta:'draft'})));
  const corrected:Record<string,JsonValue>={...message(),phase:'final_answer'};record(array(corrected.content!)[0]!).text='corrected';
  const events=value.decode(done(corrected));assert.equal(events.length,1);
  const finalMessage=completedMessage(events[0]);
  assert.ok(finalMessage?.itemId==='m1'&&finalMessage.text==='corrected'&&finalMessage.phase==='finalAnswer');
  pushAll(response,events);pushAll(response,value.decode(completed([corrected])));
  const result=response.finish();assert.equal(result.output.length,1);const output=result.output[0];
  assert.ok(output?.type==='message'&&output.itemId==='m1'&&output.text==='corrected'&&output.phase==='finalAnswer');
  assert.deepEqual(value.takeCompletedOutput(),[corrected]);
});
test('canonical_correction_keeps_item_identity_and_closed_item_boundaries',()=>{
  function streamed() {
    const value=decoder();start(value);const added={...message(),content:[]};
    value.decode(wire({type:'response.output_item.added',item:added}));
    value.decode(wire({type:'response.output_text.delta',item_id:'m1',delta:'draft'}));return value;
  }
  for(const [key,invalid] of [['id','other'],['role','user']]) {
    const value=streamed(),item=message();item[key!]=invalid!;
    assert.throws(()=>value.decode(done(item)),failure('InvalidStream'));
  }
  for(const late of [done(message()),wire({type:'response.output_text.delta',item_id:'m1',delta:'late'})]) {
    const value=streamed(),events=value.decode(done(message()));
    assert.equal(events.length,1);assert.equal(completedMessage(events[0])?.text,'Hello');
    assert.throws(()=>value.decode(late),failure('InvalidStream'));assert.throws(()=>value.decode(completed([message()])));
  }
});
test('added_only_phase_is_retained_in_native_replay_after_terminal_validation',()=>{
  for(const phase of [undefined,null]) {
    const value=decoder();start(value);
    const added={...message(),phase:'commentary',content:[]};value.decode(wire({type:'response.output_item.added',item:added}));
    const item=message();if(phase!==undefined)item.phase=phase;
    value.decode(done(item));value.decode(completed([item]));
    assert.equal(record(value.takeCompletedOutput()[0]!).phase,'commentary');
  }
});
