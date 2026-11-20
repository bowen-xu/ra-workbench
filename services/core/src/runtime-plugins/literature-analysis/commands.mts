// Original core/runtime_plugins/literature_analysis/commands.rs, Workbench c54f796.
import {AnalysisSupportError} from '../../ai/analysis-support.mts';
import {AnalysisError} from './error.mts';import {Error as HistoryError,original} from './failure.mts';import {PaperAnalysisWorkflowManager} from './manager.mts';import {AiCommandError,AiError} from '../../ai/error.mts';import type {AppStore} from '../../storage/app-store.mts';import type {HistoryRequestV1} from '@research-assistant/workbench-backend-sdk/analysis-history';import type {PaperAnalysisWorkflow} from '@research-assistant/workbench-backend-sdk/analysis-history/contracts';import {readAnalysisHistory} from '../literature-trace/service/analysis-history.mts';export * as start from './commands/start.mts';export {startPaperAnalysisWorkflow} from './commands/start.mts';
export function originalError(error:unknown):AiError {
 if (!(error instanceof AnalysisError)) throw error;
 switch(error.kind) {
  case 'Database': return AiError.fromDatabase(error.original);
  case 'InvalidInput': if(typeof error.original!=='string')throw error;return new AiError('InvalidInput',error.original);
  case 'TemporaryUnavailable': return new AiError('TemporaryUnavailable');
  case 'Core': if(!(error.original instanceof AnalysisSupportError))throw error;return error.original.intoAiError();
 }
}
export async function readSelected(store:AppStore,manager:PaperAnalysisWorkflowManager,request:HistoryRequestV1):Promise<PaperAnalysisWorkflow|null>{let workflow:PaperAnalysisWorkflow|null;const binding=store.nativeNoteTrace();if(binding!==null)workflow=await readAnalysisHistory(binding.service,store,binding.packageKey,request);else{try{const source=store.requirePaperAnalysisSource();await using db=await store.connection();try{workflow=request.kind==='get'?await source.workflow(db.raw,request.workflowId):await source.latest(db.raw,request.paperId);}catch(cause){if(!(cause instanceof AnalysisSupportError))throw cause;throw cause.intoAiError();}}catch(cause){throw original(cause instanceof AiError?cause:new AiError('TemporaryUnavailable'));}}if(workflow!==null){const paper=request.kind==='get'?workflow.paperId:request.paperId;try{workflow={...workflow,activeClientRequestId:manager.activeRequest(paper)};}catch(cause){throw original(originalError(cause));}}return workflow;}
export async function getPaperAnalysisWorkflow(store:AppStore,manager:PaperAnalysisWorkflowManager,id:string){const request:HistoryRequestV1={kind:'get',workflowId:id},workflow=await readSelected(store.clone(),manager,request);if(workflow===null)throw HistoryError.mismatch().intoWire(request,null);return workflow;}
export function getLatestPaperAnalysisWorkflow(store:AppStore,manager:PaperAnalysisWorkflowManager,paperId:string){return readSelected(store.clone(),manager,{kind:'latest',paperId});}
export async function cancelPaperAnalysisWorkflow(manager:PaperAnalysisWorkflowManager,id:string){try{return await manager.cancel(id);}catch(cause){throw AiCommandError.from(originalError(cause));}}
