// Original core/ai/docling_execution/workflow.rs, Workbench c54f796.
import type {AiRun,AiEvidenceBundle} from '../model.mts';
import type {ProviderInput,PaperGenerationResponse} from '../generation-contracts.mts';
import type {DoclingPaperOverviewDraft} from '../paper-analysis-contracts.mts';
import type {LlmModelSelection} from '../reading-contracts.mts';
import type {PreparedAgentModel} from '../../agent/model.mts';
import type {CancellationSignal} from '../provider/cancellation.mts';
import {normalizeUuid} from '@research-assistant/agent-core/conversation';
export interface PreparedOverviewRun {state:PreparedOverviewRunState;selection:LlmModelSelection;input:ProviderInput}
export interface PreparedOverviewRunState {run:AiRun;generationStageId:string;generationStarted:bigint;bundle:AiEvidenceBundle}
export interface DoclingHost {prepare(draft:DoclingPaperOverviewDraft):Promise<PreparedOverviewRun>;prepareModel(selection:LlmModelSelection):Promise<PreparedAgentModel>;execute(model:PreparedAgentModel,input:ProviderInput,shared:readonly[string,string]|null,cancellation:CancellationSignal|null):Promise<PaperGenerationResponse>;success(state:PreparedOverviewRunState,response:PaperGenerationResponse):Promise<AiRun>;failure(state:PreparedOverviewRunState,error:import('../error.mts').AiError):Promise<AiRun>}
function uuid(value:string|null):string|null {if(value===null)return null;try{return normalizeUuid(value);}catch{return null;}}
export async function runDoclingPaperOverview(host:DoclingHost,draft:DoclingPaperOverviewDraft,cancellation:CancellationSignal|null):Promise<AiRun>{const sharedConversation=draft.sharedConversationId,sharedRequest=draft.sharedRequestId,{state,selection,input}=await host.prepare(draft),conversation=sharedConversation??uuid(state.run.sharedConversationId),request=sharedRequest??uuid(state.run.sharedRequestId),model=await host.prepareModel(selection);let response:PaperGenerationResponse;try{response=await host.execute(model,input,conversation!==null&&request!==null?[conversation,request]:null,cancellation);}catch(cause){return host.failure(state,cause as import('../error.mts').AiError);}return host.success(state,response);}
