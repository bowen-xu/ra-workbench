// Original Responses native/request test fixtures; no HTTP or model is called here.
import {randomUUID} from 'node:crypto';
import {ModelError,type CompletedModelItem,type ModelMessage,type ModelRequest} from '@research-assistant/agent-core/model';
import {nativeScope,mutable,record,array} from '../model-contracts-original/fixture.mts';
export {nativeScope,mutable,record,array};
export const failure=(code:string)=>(error:unknown)=>error instanceof ModelError&&error.code===code;
export function nativeRequest(messages:readonly ModelMessage[],maxOutputTokens=1n):ModelRequest {
  return {requestId:randomUUID(),capturedHistory:null,model:nativeScope().model,
    messages,tools:[],maxOutputTokens,parallelToolCalls:false,reasoningEffort:null};
}
export const nativeMessage=(item:CompletedModelItem):ModelMessage=>({kind:'canonicalOutput',item});
