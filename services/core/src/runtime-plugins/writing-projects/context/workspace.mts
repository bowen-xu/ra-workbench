// Original core/runtime_plugins/writing_projects/context/workspace.rs, Workbench c54f796.
import type {Binding} from '../context.mts';
import type {AppStore} from '../../../storage/app-store.mts';
import type {WorkerRetention} from '../../../agent/repository/index.mts';
import type {WritingSubmissionReceipt} from '../../../agent/writing-submission.mts';
import type {WritingWorkspaceRequest} from '../../../agent/writing-workspace.mts';
import type {ApplicationScope} from '../../../agent/repository/proposal-applications.mts';
import {Error as WorkspaceError} from '../../../agent/writing-submission/workspace/index.mts';
import type {Successor} from '../../../agent/writing-submission/workspace/successor-preparation.mts';
import * as preparation from '../../../agent/writing-submission/workspace/preparation.mts';
import * as successors from '../../../agent/writing-submission/workspace/successor-preparation.mts';
import * as application from '../../../agent/writing-submission/workspace/application.mts';
import * as applyDisk from '../../../agent/writing-submission/workspace/apply-disk.mts';
import * as reconcileAdded from '../../../agent/writing-submission/workspace/reconcile-added.mts';
import {Flow} from '../../../ai/structured-resource-validation/flow.mts';
import {WorkspaceSource} from './workspace/source.mts';
export * as undo from './workspace/undo.mts';
export * as compensation from './workspace/compensation.mts';
export * as editorRestoration from './workspace/editor-restoration.mts';
export * as terminal from './workspace/terminal.mts';
type CopyPreparation={kind:'Initial';context:string}|{kind:'Successor';contextSnapshotId:string;successor:Successor};
export function prepareWorkspace(binding:Binding,store:AppStore,receipt:WritingSubmissionReceipt,context:string,request:WritingWorkspaceRequest,retention:WorkerRetention){return prepareCopy(binding,store,receipt,request,retention,{kind:'Initial',context});}
export function prepareNextWorkspace(binding:Binding,store:AppStore,receipt:WritingSubmissionReceipt,contextSnapshotId:string,successor:Successor,request:WritingWorkspaceRequest,retention:WorkerRetention){return prepareCopy(binding,store,receipt,request,retention,{kind:'Successor',contextSnapshotId,successor});}
export function beginApplication(binding:Binding,store:AppStore,conversation:string,proposal:string,operation:string,request:WritingWorkspaceRequest,retention:WorkerRetention){return withSnapshotSource(binding,store,operation,request,retention,(owner,manuscript,source)=>application.beginWithSnapshot(owner,conversation,proposal,operation,manuscript,(db,root,scope)=>source.capture(db,root,scope)));}
export function resumeApplication(binding:Binding,store:AppStore,scope:ApplicationScope,request:WritingWorkspaceRequest,retention:WorkerRetention){return withSnapshotSource(binding,store,scope.operation,request,retention,(owner,manuscript,source)=>application.resumeWithSnapshot(owner,scope,manuscript,(db,root,identity)=>source.capture(db,root,identity)));}
function prepareCopy(binding:Binding,store:AppStore,receipt:WritingSubmissionReceipt,request:WritingWorkspaceRequest,retention:WorkerRetention,kind:CopyPreparation){return withSnapshotSource(binding,store,receipt.requestId,request,retention,async(owner,manuscript,source)=>{let result;try{result=kind.kind==='Initial'?await preparation.prepare(owner,receipt,kind.context,manuscript,(db,root,scope)=>source.capture(db,root,scope)):await successors.prepare(owner,receipt,kind.contextSnapshotId,kind.successor,manuscript,(db,root,scope)=>source.capture(db,root,scope));}catch(cause){throw Flow.original(cause);}if(result.kind==='Ready')return result.prepared;throw Flow.need(result.input);});}
export function withSnapshotSource<T>(binding:Binding,store:AppStore,operation:string,request:WritingWorkspaceRequest,retention:WorkerRetention,attempt:(owner:AppStore,manuscript:string,source:WorkspaceSource)=>Promise<T>):Promise<T>{const manuscript=request.manuscriptId;return withSource(binding,store,WorkspaceSource.new(binding.clone(),operation,request),retention,(owner,source)=>attempt(owner,manuscript,source));}
export function applyDiskFile(binding:Binding,store:AppStore,scope:ApplicationScope,path:string,addedOnly:boolean,retention:WorkerRetention){return withSource(binding,store,WorkspaceSource.empty(binding.clone(),scope.operation),retention,(owner,source)=>applyDisk.applyWithIndex(owner,scope,path,addedOnly,path=>source.captureIndex(path)));}
export function reconcileDiskFile(binding:Binding,store:AppStore,scope:ApplicationScope,path:string,addedOnly:boolean,retention:WorkerRetention){return withSource(binding,store,WorkspaceSource.reconciliation(binding.clone(),scope.operation),retention,(owner,source)=>reconcileAdded.reconcileWithIndex(owner,scope,path,addedOnly,path=>source.captureIndex(path)));}
export function withSource<T>(binding:Binding,store:AppStore,source:WorkspaceSource,retention:WorkerRetention,attempt:(owner:AppStore,source:WorkspaceSource)=>Promise<T>):Promise<T>{return withMappedSource(binding,store,source,retention,attempt,(_source,cause)=>cause);}
export async function withMappedSource<T,E>(binding:Binding,store:AppStore,source:WorkspaceSource,retention:WorkerRetention,attempt:(owner:AppStore,source:WorkspaceSource)=>Promise<T>,mapSourceError:(source:WorkspaceSource|null,cause:WorkspaceError)=>E):Promise<T>{const accepted=(async()=>{await using lifetime=source;for(;;){let result:{ok:true;value:T}|{ok:false;error:unknown};try{result=await retention.spawn(async()=>{source.begin();try{return {ok:true as const,value:await attempt(store.clone(),source)};}catch(error){return {ok:false as const,error};}});}catch{throw mapSourceError(null,new WorkspaceError('RecoveryRequired'));}if(result.ok)return result.value;if(result.error instanceof Flow&&result.error.kind==='need'){try{await source.resolve(result.error.need);}catch(cause){throw mapSourceError(source,cause as WorkspaceError);}}else if(result.error instanceof Flow&&result.error.kind==='fail')throw result.error.failure.error;else throw result.error;}})();return accepted;}
