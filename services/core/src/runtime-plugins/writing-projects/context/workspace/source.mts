// Original core/runtime_plugins/writing_projects/context/workspace/source.rs, Workbench c54f796.
import type {PreparedEditorRestoration,EditorRestoreAdmission} from '../../../../agent/writing-submission/workspace/restore-editor.mts';
import type {Connection} from '../../../../storage/connection.mts';
import type {WritingWorkspaceRequest,WritingWorkspaceSnapshot} from '../../../../agent/writing-workspace.mts';
import {WritingSubmissionError} from '../../../../agent/writing-submission.mts';
import {FileIndex} from '../../../../agent/writing-workspace/index.mts';
import {Error as WorkspaceError} from '../../../../agent/writing-submission/workspace.mts';
import type {EditorObservation,UndoCheckpointVersion} from '../../../../agent/writing-submission/workspace.mts';
import type {ApplicationScope} from '../../../../agent/repository/proposal-applications.mts';
import {checkpointSourceError} from '../../../../agent/writing-application-commands.mts';
import {readWith} from '../../../../agent/writing-submission/workspace/undo-checkpoint.mts';
import {validateScope,fromFiles} from '../../../../agent/writing-workspace/snapshot.mts';
import type {WorkspaceIdentity} from '@research-assistant/agent-core/workspace';
import type {Input} from '@research-assistant/workbench-backend-sdk/writing-project';
import {rejectionCode,rejectionMessage} from '@research-assistant/workbench-backend-sdk/writing-project';
import type {CheckpointRecord} from '@research-assistant/workbench-backend-sdk/writing-checkpoint';
import {Flow,Failure} from '../../../../ai/structured-resource-validation/flow.mts';
import type {WritingContextError,ContextNeed} from '../../../../agent/writing-context.mts';
import {isWritingContextError,writingContextErrorMessage} from '../../../../agent/writing-context.mts';
import {RuntimePluginError} from '../../../index.mts';
import {NativeProfile,NativeHostError,type ProjectOperation} from '../../../native/index.mts';
import {accept} from '../../../native/package.mts';
import type {Binding} from '../../context.mts';
import {Reader} from '../reader.mts';
import {Resources} from '../resources.mts';
import {Resources as CheckpointResources} from '../../files/checkpoints.mts';
import {Resources as IndexResources,PreparedIndex} from '../../files/agent-index.mts';
import {failure,dataFailure} from '../../index.mts';
function context(cause:unknown):WorkspaceError{if(!isWritingContextError(cause))throw cause;return WorkspaceError.from(new WritingSubmissionError('Context',cause));}
function sourceFailure(cause:Failure<WritingContextError>,key:string):WorkspaceError{let error:NativeHostError;switch(cause.cause.kind){case 'original':return context(cause.error);case 'nativeRejection':error=failure('plugin_host_source_rejected',writingContextErrorMessage(cause.error),key);error.instanceId=cause.cause.origin.instanceId;error.requestId=cause.cause.origin.nativeRequestId;break;case 'sourceData':error=dataFailure(cause.cause.error);break;case 'sourceDatabase':error=failure('storage_error','工作副本来源的数据库读取失败。',key);error.queryDatabaseError=cause.cause.error;break;case 'sourceReadUnavailable':error=failure('plugin_host_source_unavailable',writingContextErrorMessage(cause.error),key);break;}return WorkspaceError.from(WritingSubmissionError.fromNative(error));}
function native(cause:unknown,operation:string):WorkspaceError{if(!(cause instanceof NativeHostError))throw cause;cause.operationId=operation;return WorkspaceError.from(WritingSubmissionError.fromNative(cause));}
function resourceFailure(cause:unknown,key:string,operation:string):WorkspaceError{if(!(cause instanceof RuntimePluginError))throw cause;return native(failure(cause.code,cause.message,key),operation);}
export class WorkspaceSource implements AsyncDisposable {
  commandScope:ApplicationScope|null=null;private request:WritingWorkspaceRequest|null=null;private editor:EditorObservation|null=null;private reader:Reader|null=null;private operation:ProjectOperation|null=null;private deferIndexFailure=false;private deferredIndexError:readonly[string,WorkspaceError]|null=null;private checkpointResources:CheckpointResources|null=null;private indexResources:IndexResources|null=null;
  private constructor(private readonly binding:Binding,private requestId:string){}
  static new(binding:Binding,id:string,request:WritingWorkspaceRequest){const value=this.empty(binding,id);value.request=structuredClone(request);return value;}
  static empty(binding:Binding,id:string){return new WorkspaceSource(binding,id);}
  static editor(binding:Binding,id:string,current:EditorObservation){const value=this.empty(binding,id);value.editor=current;return value;}
  static reconciliation(binding:Binding,id:string){const value=this.empty(binding,id);value.deferIndexFailure=true;return value;}
  async prepareEditor(id:string,prepare:(current:EditorObservation,source:WorkspaceSource)=>Promise<PreparedEditorRestoration>):Promise<EditorRestoreAdmission>{const current=this.editor;if(current===null)throw new Error('editor restoration retains its observation');this.editor=null;try{return (await prepare(current,this)).admit(id,current);}catch(cause){this.editor=current;throw cause;}}
  async commandCheckpoint(db:Connection,scope:ApplicationScope,path:string){this.requestId=scope.operation;this.commandScope=scope;try{return await this.readCheckpoint(db,scope.manuscript,path);}catch(cause){if(cause instanceof Flow)throw cause.mapError(error=>checkpointSourceError(error,scope));throw cause;}}
  begin(){this.reader?.begin();}
  private contextFailure(cause:unknown):never{if(cause instanceof Flow){if(cause.kind==='need')throw cause;throw Flow.original(sourceFailure(cause.failure,this.binding.packageKey));}throw cause;}
  async capture(db:Connection,root:string,scope:WorkspaceIdentity):Promise<WritingWorkspaceSnapshot>{try{validateScope(scope);}catch(cause){throw Flow.original(context(cause));}await this.ensureReader();if(this.request===null)throw new Error('capture has its original input');let files;try{files=await this.reader!.workspaceFiles(db,this.request.manuscriptId);}catch(cause){this.contextFailure(cause);}const request=this.request;this.request=null;try{return await fromFiles(root,scope,request,files);}catch(cause){throw Flow.original(context(cause));}}
  async withRequest<T>(attempt:(request:WritingWorkspaceRequest,source:WorkspaceSource)=>Promise<T>):Promise<T>{const request=this.request;if(request===null)throw new Error('compensation retains its original input');this.request=null;try{return await attempt(request,this);}finally{this.request=request;}}
  async captureUndo(db:Connection,root:string,scope:WorkspaceIdentity,versions:readonly UndoCheckpointVersion[]){const request=this.request;if(request===null)throw new Error('undo preflight retains its original request');this.request=null;let records;try{records=await readWith(request,versions,(id,path)=>this.readCheckpoint(db,id,path));}finally{this.request=request;}const snapshot=await this.capture(db,root,scope);return [snapshot,records] as const;}
  private async readCheckpoint(db:Connection,id:string,path:string):Promise<CheckpointRecord|null>{await this.ensureReader();if(this.checkpointResources===null){let package_;try{package_=await accept(this.binding.catalog,this.binding.packageKey,NativeProfile.WritingProjects);}catch(cause){throw Flow.original(native(cause,this.requestId));}try{this.checkpointResources=await CheckpointResources.load(this.binding.catalog,package_);}catch(cause){throw Flow.original(resourceFailure(cause,this.binding.packageKey,this.requestId));}}let decision,origin;try{[decision,origin]=await this.reader!.workspaceCheckpoint(db,this.checkpointResources,id,path);}catch(cause){this.contextFailure(cause);}if(decision.kind==='checkpoint'&&decision.decision.phase==='read'&&(decision.decision.record===null||decision.decision.record.checkpoint.manuscriptId===id&&decision.decision.record.checkpoint.relativePath===path))return structuredClone(decision.decision.record);const error=decision.kind==='checkpoint'&&decision.decision.phase==='rejected'?failure(rejectionCode(decision.decision.reason),rejectionMessage(decision.decision.reason),this.binding.packageKey):failure('plugin_host_response_mismatch','写作检查点结果与本次读取不匹配。',this.binding.packageKey);error.instanceId=origin.instanceId;error.requestId=origin.nativeRequestId;throw Flow.original(native(error,this.requestId));}
  private async ensureReader():Promise<void>{if(this.reader!==null)return;let package_;try{package_=await accept(this.binding.catalog,this.binding.packageKey,NativeProfile.WritingProjects);}catch(cause){throw Flow.original(native(cause,this.requestId));}let resources;try{resources=await Resources.load(this.binding.catalog,package_);}catch(cause){throw Flow.original(resourceFailure(cause,this.binding.packageKey,this.requestId));}this.reader=new Reader(resources,this.binding.packageKey);}
  async captureIndex(path:string):Promise<FileIndex>{const deferred=this.deferredIndexError;this.deferredIndexError=null;if(deferred!==null){if(deferred[0]!==path)throw Flow.original(new WorkspaceError('RecoveryRequired'));throw Flow.original(deferred[1]);}await this.ensureReader();if(this.indexResources===null){let package_;try{package_=await accept(this.binding.catalog,this.binding.packageKey,NativeProfile.WritingProjects);}catch(cause){throw Flow.original(native(cause,this.requestId));}try{this.indexResources=await IndexResources.load(this.binding.catalog,package_);}catch(cause){throw Flow.original(resourceFailure(cause,this.binding.packageKey,this.requestId));}}let policy,origin;try{[policy,origin]=this.reader!.agentFilePolicy(path);}catch(cause){this.contextFailure(cause);}return FileIndex.runtime(new PreparedIndex(this.indexResources,policy,origin,this.requestId));}
  async resolve(input:ContextNeed):Promise<void>{const path=this.deferIndexFailure&&input.kind==='prepareAgentFileChanges'&&input.relativePaths.length===1?input.relativePaths[0]!:null;try{await this.resolveNative(input);}catch(cause){if(path!==null&&cause instanceof WorkspaceError){this.deferredIndexError=[path,cause];return;}throw cause;}}
  private async resolveNative(input:Input):Promise<void>{if(this.operation===null){try{this.operation=await this.binding.service.projectOperation(this.binding.packageKey);}catch(cause){throw native(cause,this.requestId);}}let decision;try{decision=await this.binding.service.projectDecision(this.binding.packageKey,input);}catch(cause){throw native(cause,this.requestId);}if(this.reader===null)throw new Error('pause requires its reader');try{this.reader.resolve(decision);}catch(cause){throw native(cause,this.requestId);}}
  checkpoint(db:Connection,manuscript:string,path:string){return this.readCheckpoint(db,manuscript,path);}
  index(path:string){return this.captureIndex(path);}
  async [Symbol.asyncDispose](){if(this.operation!==null){this.operation[Symbol.dispose]();this.operation=null;}}
}
