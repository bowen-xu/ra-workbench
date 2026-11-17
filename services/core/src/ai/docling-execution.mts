// Original core/ai/docling_execution.rs, Workbench c54f796.
import type {AppStore} from '../storage/app-store.mts';
import type {AgentModelResolver,PreparedAgentModel} from '../agent/model.mts';
import type {AgentSessionService} from '../agent/service.mts';
import type {ProviderInput,PaperGenerationResponse} from './generation-contracts.mts';
import type {CancellationSignal} from './provider/cancellation.mts';
import {CancellationSignal as Signal} from './provider/cancellation.mts';
import type {LlmModelSelection} from './reading-contracts.mts';
import {AiError} from './error.mts';
import * as transport from './paper-reading-shared-transport.mts';
export * from './docling-execution/workflow.mts';
export {NativeDoclingHost} from './docling-execution/native.mts';
export class DoclingExecution {
  constructor(private readonly store:AppStore,private readonly models:AgentModelResolver,private readonly sessions:AgentSessionService|null){}
  async prepareModel(selection:LlmModelSelection):Promise<PreparedAgentModel>{try{return await this.models.prepare('Review',{providerId:selection.providerId,modelId:selection.modelId,reasoningEffort:selection.reasoningEffort,serviceTier:null});}catch{throw new AiError('Provider','invalid_request');}}
  async execute(model:PreparedAgentModel,input:ProviderInput,shared:readonly[string,string]|null,cancellation:CancellationSignal|null):Promise<PaperGenerationResponse>{const hasImages=input.messages.some(message=>message.images.length>0);let response;if(this.sessions&&shared)response=await (hasImages?transport.callPreparedVisionSubmission:transport.callPreparedTextSubmission)(this.store.clone(),this.sessions,model,input,shared[0],shared[1],cancellation??new Signal());else if(hasImages)response=await transport.callPreparedVision(model,input,true,null,cancellation);else response=await transport.callPreparedText(model,input,true,8000,cancellation);return {content:response.content,inputTokens:response.inputTokens,outputTokens:response.outputTokens};}
}
