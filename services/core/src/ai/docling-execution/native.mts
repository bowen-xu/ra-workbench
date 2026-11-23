// Original core/ai/docling_execution/native.rs, Workbench c54f796.
import type {AppStore} from '../../storage/app-store.mts';
import type {DatabaseGuard} from '../../data-interface/database.mts';
import type {JsonCredentialStore} from '../credential.mts';
import type {LiteratureTraceService} from '../../runtime-plugins/literature-trace/service.mts';
import {NativeHostError,NativeProfile} from '../../runtime-plugins/native/index.mts';
import type {DoclingPaperOverviewDraft} from '../paper-analysis-contracts.mts';
import type {LlmModelSelection} from '../reading-contracts.mts';
import {PrepareRequest} from '../paper-reading-contracts.mts';
import type {ProviderInput,PaperGenerationResponse} from '../generation-contracts.mts';
import type {PreparedAgentModel} from '../../agent/model.mts';
import type {CancellationSignal} from '../provider/cancellation.mts';
import {AiCommandError,AiError} from '../error.mts';
import {DoclingExecution} from '../docling-execution.mts';
import type {DoclingHost,PreparedOverviewRun,PreparedOverviewRunState} from './workflow.mts';
import {finishSuccess} from './terminal.mts';
import * as runs from '../run-state-repository.mts';
import {hashText} from '../generation-support.mts';
import type {WorkflowInputV1} from '@research-assistant/workbench-backend-sdk/analysis-workflow/wire';
export class NativeDoclingHost implements DoclingHost {
  constructor(readonly store:AppStore,readonly credentials:JsonCredentialStore,readonly execution:DoclingExecution,readonly service:LiteratureTraceService,readonly key:string){}
  private async validate(input:WorkflowInputV1):Promise<void>{
    let decision,origin;
    try{[decision,origin]=await this.service.analysisWorkflowDecision(this.key,input);}catch(cause){if(!(cause instanceof NativeHostError))throw cause;throw new AiError('NativeWorkflow',{code:'native_workflow_failed',failure:cause});}
    if(decision.kind==='validated'&&decision.rejection===null)return;
    const mapped=decision.kind==='validated'?AiError.fromAnalysisWorkflow(decision.rejection):new AiError('Provider','plugin_host_response_mismatch');
    const failure=NativeHostError.forProfile(NativeProfile.NoteTraceDecision,mapped.code(),String(mapped)).package(this.key);failure.instanceId=origin.instanceId;failure.requestId=origin.nativeRequestId;throw new AiError('NativeWorkflow',{code:mapped.code(),failure});
  }
  async prepare(draft:DoclingPaperOverviewDraft):Promise<PreparedOverviewRun>{try{await this.validate({kind:'validateDoclingStart',revision:draft.overviewProfileSelectionRevision,hasTemplate:draft.paperTemplateRef!==null});const [prepared,snapshot,assets]=draft.contextSnapshotId!==null?await this.service.loadDoclingSnapshot(this.store.clone(),this.key,draft.paperId,draft.contextSnapshotId):await this.service.prepareDoclingContext(this.store.clone(),this.key,new PrepareRequest(draft.paperId,draft.attachmentIds,draft.imageAssets));await this.validate({kind:'validateDoclingSources',statuses:prepared.attachmentStatuses.map(status=>status.parseStatus),pictureCount:prepared.pictureItemCount});const draftTask=await this.service.buildAnalysisOverviewTask(this.key,{paperId:draft.paperId,attachmentIds:draft.attachmentIds,selectionRevision:draft.overviewProfileSelectionRevision,template:draft.paperTemplateRef,modelSelection:draft.modelSelection}),preview=await this.service.previewAnalysisOverview(this.store.clone(),this.credentials.clone(),this.key,draftTask);const task={...draftTask,confirmedScopeHash:preview.scopeHash,cloudConsentVersion:preview.requiresCloudConsent?'ai-cloud-consent-v1':draftTask.cloudConsentVersion};let shared:readonly[string,string]|null;if(draft.sharedConversationId!==null&&draft.sharedRequestId!==null)shared=[draft.sharedConversationId,draft.sharedRequestId];else if(draft.sharedConversationId===null&&draft.sharedRequestId===null)shared=null;else throw new AiError('InvalidInput','结构化阅读共享提交身份不完整');const run=await this.service.admitAnalysisOverview(this.store.clone(),this.credentials.clone(),this.key,task,shared),runId=run.id;await journal(this.store,async db=>{await db.raw.run('update ai_runs set context_snapshot_id = ?2 where id = ?1',[runId,snapshot.snapshotId]);});const retrievalStarted=process.hrtime.bigint(),retrievalStage=await journal(this.store,db=>runs.beginStage(db.raw,runId,'retrieving',run.scopeHash));const bundle=await this.service.persistAnalysisDoclingEvidence(this.store.clone(),this.key,run,prepared.contextItems,assets);let bundleText='';try{bundleText=JSON.stringify(bundle);}catch{}await journal(this.store,db=>runs.completeStage(db.raw,retrievalStage,{outputHash:hashText(bundleText),inputTokens:null,outputTokens:null,durationMs:elapsedMs(retrievalStarted)}));const generationStarted=process.hrtime.bigint(),[input]=await this.service.renderDoclingOverviewPrompt(this.key,{items:prepared.contextItems,assets:Object.fromEntries(assets),profile:run.overviewProfile,evidence:bundle.items.map(item=>({citationKey:item.citationKey,quoteExact:item.quoteExact}))});const stage=await journal(this.store,db=>runs.beginStage(db.raw,runId,'generating',hashText(input.auditText)));return {state:{run,generationStageId:stage,generationStarted,bundle},selection:{providerId:preview.providerId,modelId:preview.modelId,reasoningEffort:preview.reasoningEffort},input};}catch(cause){throw AiCommandError.from(cause);}}
  prepareModel(selection:LlmModelSelection){return this.execution.prepareModel(selection);}
  execute(model:PreparedAgentModel,input:ProviderInput,shared:readonly[string,string]|null,cancellation:CancellationSignal|null){return this.execution.execute(model,input,shared,cancellation);}
  async success(state:PreparedOverviewRunState,response:PaperGenerationResponse){try{return await finishSuccess(this,state,response);}catch(cause){throw AiCommandError.from(cause);}}
  async failure(state:PreparedOverviewRunState,error:AiError):Promise<import('../model.mts').AiRun>{if(outcomeUnknown(error))throw AiCommandError.from(error);await journal(this.store,db=>runs.failStage(db.raw,state.generationStageId,error.code(),'结构化阅读生成失败；未保存 provider 原始响应',elapsedMs(state.generationStarted))).catch(()=>{});await finishFailed(this.store,state.run.id,error);throw AiCommandError.from(error);}
}
export async function journal<T>(store:AppStore,operation:(db:DatabaseGuard)=>Promise<T>):Promise<T>{return store.clone().blocking(async local=>{await using db=await local.connection();return await operation(db);});}
export function elapsedMs(started:bigint):bigint{const value=(process.hrtime.bigint()-started)/1_000_000n;return value>9223372036854775807n?9223372036854775807n:value;}
export function outcomeUnknown(error:AiError):boolean{return ['data_operation_outcome_unknown','ai_run_terminal_outcome_unknown'].includes(error.code());}
export async function finishFailed(store:AppStore,run:string,error:AiError):Promise<void>{await journal(store,db=>runs.finishRunGuarded(db,run,error.kind==='Canceled'?'canceled':'failed',error.code(),'结构化阅读 AI 提取失败',null));}
