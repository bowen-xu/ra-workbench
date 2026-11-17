// Original native_item_history/runner_unknown.rs at Workbench c54f796.
import assert from 'node:assert/strict';import {test} from 'node:test';
import {ToolRegistry,ToolRegistration} from '@research-assistant/agent-core/tool-registry';
import {reconstructHistory} from '@research-assistant/agent-core/model';
import {setup,limits,start,done,complete,native,uuid,TurnRunner,RunError,ModelError} from './native-item-runner-fixture.mts';
test('cancellation_after_unroutable_raw_intent_keeps_a_paired_unexecuted_result',async()=>{
 for(const namespace of [null,'','foreign::']){
  const fixture=setup([[start('r'),done(complete({type:'toolCall',callId:'missing',name:namespace===null?'unregistered':'read',rawArgumentsJson:'{',namespace},native('function_call','fc'))),new ModelError('Canceled')]]),registry=ToolRegistry.fromRegistrations([ToolRegistration.new([{namespace:null,name:'read',description:'read',parameters:{type:'object'}}],fixture.tools)]);
  await assert.rejects(()=>new TurnRunner({transport:fixture.transport,tools:registry,sink:fixture.sink,ids:fixture.ids,limits:limits()}).run(uuid(2),fixture.request),error=>error instanceof RunError&&error.code==='Model'&&error.cause instanceof ModelError&&error.cause.code==='Canceled');assert.equal(fixture.tools.calls,0);assert.ok([...fixture.sink.state.history.turn(uuid(2))?.items.values()??[]].some(item=>item.kind.type==='toolResult'&&item.kind.isError===true&&item.text.includes('unsupported_tool')));assert.doesNotThrow(()=>reconstructHistory(fixture.sink.state.history));
 }
});
