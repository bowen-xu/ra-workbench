// Original responses_decoder/tests/tool_done.rs: complete authoritative done-call test.
import test from 'node:test';
import assert from 'node:assert/strict';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {decoder,start,done,completed,call,completedCall,plainAssembler,pushAll,wire} from './fixture.mts';
test('streamed_function_metadata_and_arguments_are_drafts_until_output_item_done',()=>{
  for(const [name,namespace,raw] of [['write',null,' {"value":"done"} '],['read','foreign::','{'],['read','','']] as const) {
    const value=decoder(),response=plainAssembler();pushAll(response,start(value));
    const added={...call(),arguments:'{"value":"draft"}',namespace:'draft::'};
    assert.deepEqual(value.decode(wire({type:'response.output_item.added',item:added})),[]);
    for(const event of [
      {type:'response.function_call_arguments.delta',item_id:'f1',delta:'untrusted draft {'},
      {type:'response.function_call_arguments.done',item_id:'f1',arguments:'another draft'},
    ])assert.deepEqual(value.decode(wire(event)),[]);
    const finalItem:Record<string,JsonValue>={...call(),name,arguments:raw};if(namespace!==null)finalItem.namespace=namespace;
    const events=value.decode(done(finalItem));assert.equal(events.length,1);
    const intent=completedCall(events[0]);
    assert.ok(intent?.callId==='call1'&&intent.name===name&&intent.namespace===namespace&&intent.rawArgumentsJson===raw);
    pushAll(response,events);pushAll(response,value.decode(completed([finalItem])));
    const result=response.finish();assert.equal(result.toolCalls.length,1);
    assert.equal(result.toolCalls[0]!.callId,'call1');assert.equal(result.toolCalls[0]!.name,name);
    assert.equal(result.toolCalls[0]!.namespace,namespace);assert.equal(result.toolCalls[0]!.rawArgumentsJson,raw);
    assert.deepEqual(value.takeCompletedOutput(),[finalItem]);
  }
});
