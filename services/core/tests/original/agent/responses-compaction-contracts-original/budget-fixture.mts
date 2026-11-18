// Original compaction_input/budget/tests.rs Bytes and fixture; estimator is the real abstract owner.
import {randomUUID} from 'node:crypto';
import {accounting,compaction_strategy} from '@research-assistant/agent-core/context';
import type {ModelMessage,ModelRequest,ToolDefinition} from '@research-assistant/agent-core/model';
import {encodeCanonicalJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {Mutable} from '../model-contracts-original/fixture.mts';
export {mutable,record,array} from '../model-contracts-original/fixture.mts';
export const borrowMutable=<T,>(value:T):Mutable<T>=>value as Mutable<T>;
export {canonical,parse,failure} from '../responses-continuation-original/fixture.mts';
export class Bytes extends accounting.ContextTokenEstimator {
  estimate(_messages:readonly ModelMessage[],_tools:readonly ToolDefinition[]):bigint|null{return 1n;}
  override estimateCompaction(output:compaction_strategy.CompactionOutput):bigint|null {
    return output.kind==='remote_window'?BigInt(encodeCanonicalJsonValue(output.value).length):null;
  }
}
export function fixture():[ModelRequest,Mutable<accounting.ContextAccounting>] {
  const model={providerId:'fixture',modelId:'producer',revision:'exact'};
  const request:ModelRequest={capturedHistory:null,requestId:randomUUID(),model:{...model},messages:[],tools:[],
    maxOutputTokens:1n,parallelToolCalls:false,reasoningEffort:null};
  const context=new accounting.ContextAccounting({model,budget:{context_window_tokens:1200n,effective_percent:80,
    configured_trigger_tokens:null,output_reserve_tokens:1n},unknown_window_trigger_tokens:null,estimator:new Bytes()});
  return [request,borrowMutable(context)];
}
export const output=(id:string)=>({type:'function_call_output',id,call_id:id,output:'large'.repeat(100),success:false,metadata:{kept:true}});
