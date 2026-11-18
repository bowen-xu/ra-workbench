// Original responses_decoder/tests.rs helpers and codex_compatibility.rs assembler fixture.
import {ResponseAssembler,type ModelStreamEvent,type AssistantMessage,type ToolCallIntent} from '@research-assistant/agent-core/model';
import {ResponsesDecoder} from '../../../../src/agent/model/responses-decoder.mts';
import {nativeScope,mutable,record,array} from '../model-contracts-original/fixture.mts';
import {wire,parse,failure} from '../responses-continuation-original/fixture.mts';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
export {ResponsesDecoder,nativeScope,mutable,record,array,wire,parse,failure};
export const decoder=()=>ResponsesDecoder.new(nativeScope(),4096n,2n);
export const start=(value:ResponsesDecoder)=>value.decode(wire({type:'response.created',response:{
  id:'r1',model:'fixture',headers:{'OpenAI-Model':'fixture'}}}));
export const done=(item:JsonValue)=>wire({type:'response.output_item.done',item});
export const completed=(output:JsonValue[])=>wire({type:'response.completed',response:{id:'r1',model:'fixture',status:'completed',
  output,usage:{input_tokens:20n,output_tokens:10n}}});
export const message=():Record<string,JsonValue>=>({id:'m1',type:'message',role:'assistant',content:[{type:'output_text',text:'Hello'}]});
export const call=():Record<string,JsonValue>=>({id:'f1',type:'function_call',call_id:'call1',name:'read',arguments:'{}'});
export function completedMessage(event:ModelStreamEvent|undefined):AssistantMessage|null {
  return event?.kind==='outputItemDone'&&event.item.normalized?.type==='message'?event.item.normalized:null;
}
export function completedCall(event:ModelStreamEvent|undefined):ToolCallIntent|null {
  return event?.kind==='outputItemDone'&&event.item.normalized?.type==='toolCall'?event.item.normalized:null;
}
export const plainAssembler=()=>ResponseAssembler.new({textBytes:4096n,argumentBytes:4096n,toolCalls:2n});
export const assembler=()=>plainAssembler().withRequestedModel({providerId:'fixture',modelId:'configured-fallback',revision:null});
export const pushAll=(response:ResponseAssembler,events:readonly ModelStreamEvent[])=>{for(const event of events)response.push(event);};
