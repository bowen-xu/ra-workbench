import * as workspaceMethods from './context/workspace.mts';
import * as undoMethods from './context/workspace/undo.mts';
import * as compensationMethods from './context/workspace/compensation.mts';
import * as editorMethods from './context/workspace/editor-restoration.mts';
import * as terminalMethods from './context/workspace/terminal.mts';
import * as independentMethods from './context/independent.mts';
import type {SharedDatabase} from '../../data-interface/database.mts';
import type {WritingPrepareIntent,WritingPrepareSource,QueuePreviewPrepareIntent,QueuePreviewPrepareSource} from '../../data-interface/index.mts';
import {type WorkerRetention} from '../../agent/repository/index.mts';
import type {PrepareIntent,PrepareSource} from '../../agent/repository/input-queue/queued-compaction.mts';
import {WritingStorageError,WritingSubmissionError,prepareWorkerFailure} from '../../agent/writing-submission.mts';
import {Flow} from '../../ai/structured-resource-validation/flow.mts';
import {RuntimePluginError,type RuntimePluginCatalog,type RuntimePluginPackage} from '../index.mts';
import {NativeHostError,NativeProfile,type NativePreviewService} from '../native/index.mts';
import {ContextCatalogReadError} from '../../agent/context-catalog.mts';
import {accept} from '../native/package.mts';
import {failure} from './index.mts';
import {Resources} from './context/resources.mts';
import {Reader} from './context/reader.mts';
import {ScopeResources} from './context/scope.mts';
import * as catalog from './context/catalog.mts';
import {readContext} from './context/current-file.mts';
export * as workspace from './context/workspace.mts';
export * as independent from './context/independent.mts';
export {contextRuntimeExtension} from '../../agent/context-session/resource-tools/writing-runtime.mts';
type Tail<T extends readonly unknown[]>=T extends readonly [unknown,...infer R]?R:never;
type Attempt<T>=(db:SharedDatabase,reader:Reader)=>Promise<T>;
export class Binding {
  constructor(readonly service:NativePreviewService,readonly catalog:RuntimePluginCatalog,readonly packageKey:string){}
  clone(){return this;}
  prepareWorkspace(...args:Tail<Parameters<typeof workspaceMethods.prepareWorkspace>>){return workspaceMethods.prepareWorkspace(this,...args);}
  prepareNextWorkspace(...args:Tail<Parameters<typeof workspaceMethods.prepareNextWorkspace>>){return workspaceMethods.prepareNextWorkspace(this,...args);}
  beginApplication(...args:Tail<Parameters<typeof workspaceMethods.beginApplication>>){return workspaceMethods.beginApplication(this,...args);}
  resumeApplication(...args:Tail<Parameters<typeof workspaceMethods.resumeApplication>>){return workspaceMethods.resumeApplication(this,...args);}
  applyDiskFile(...args:Tail<Parameters<typeof workspaceMethods.applyDiskFile>>){return workspaceMethods.applyDiskFile(this,...args);}
  reconcileDiskFile(...args:Tail<Parameters<typeof workspaceMethods.reconcileDiskFile>>){return workspaceMethods.reconcileDiskFile(this,...args);}
  admitUndo(...args:Tail<Parameters<typeof undoMethods.admitUndo>>){return undoMethods.admitUndo(this,...args);}
  applyUndoFile(...args:Tail<Parameters<typeof undoMethods.applyUndoFile>>){return undoMethods.applyUndoFile(this,...args);}
  reconcileUndoFile(...args:Tail<Parameters<typeof undoMethods.reconcileUndoFile>>){return undoMethods.reconcileUndoFile(this,...args);}
  checkApplicationCompensation(...args:Tail<Parameters<typeof compensationMethods.checkApplicationCompensation>>){return compensationMethods.checkApplicationCompensation(this,...args);}
  checkUndoCompensation(...args:Tail<Parameters<typeof compensationMethods.checkUndoCompensation>>){return compensationMethods.checkUndoCompensation(this,...args);}
  rollbackApplicationFile(...args:Tail<Parameters<typeof compensationMethods.rollbackApplicationFile>>){return compensationMethods.rollbackApplicationFile(this,...args);}
  rollbackUndoFile(...args:Tail<Parameters<typeof compensationMethods.rollbackUndoFile>>){return compensationMethods.rollbackUndoFile(this,...args);}
  prepareEditorCompensation(...args:Tail<Parameters<typeof editorMethods.prepareEditorCompensation>>){return editorMethods.prepareEditorCompensation(this,...args);}
  prepareUndoEditorCompensation(...args:Tail<Parameters<typeof editorMethods.prepareUndoEditorCompensation>>){return editorMethods.prepareUndoEditorCompensation(this,...args);}
  verifyRunningProof(...args:Tail<Parameters<typeof terminalMethods.verifyRunningProof>>){return terminalMethods.verifyRunningProof(this,...args);}
  listPendingApplications(...args:Tail<Parameters<typeof terminalMethods.listPendingApplications>>){return terminalMethods.listPendingApplications(this,...args);}
  listPendingUndos(...args:Tail<Parameters<typeof terminalMethods.listPendingUndos>>){return terminalMethods.listPendingUndos(this,...args);}
  prepareIndependent(...args:Tail<Parameters<typeof independentMethods.prepareIndependent>>){return independentMethods.prepareIndependent(this,...args);}
  prepare(database:SharedDatabase,intent:WritingPrepareIntent,source:WritingPrepareSource,retention:WorkerRetention){return this.run(database,intent.operation(),retention,needsScope(source.request.resources),(db,reader)=>db.prepareWritingContext(intent,source,reader));}
  preview(database:SharedDatabase,intent:QueuePreviewPrepareIntent,source:QueuePreviewPrepareSource,retention:WorkerRetention){return this.run(database,intent.requestId,retention,needsScope(source.request.resources),(db,reader)=>db.prepareQueuePreviewContext(intent,source,reader));}
  compact(database:SharedDatabase,intent:PrepareIntent,source:PrepareSource,retention:WorkerRetention){return this.run(database,intent.requestId,retention,needsScope(source.request.resources),(db,reader)=>db.prepareQueuedCompactionContext(intent,source,reader));}
  async run<T>(database:SharedDatabase,operation:string,retention:WorkerRetention,scopeRequired:boolean,attempt:Attempt<T>):Promise<T>{const accepted=this.runOwned(database,operation,retention,scopeRequired,attempt);try{return await accepted;}catch(cause){if(cause instanceof WritingSubmissionError)throw cause;throw cause;}}
  async runOwned<T>(database:SharedDatabase,operation:string,retention:WorkerRetention,scopeRequired:boolean,attempt:Attempt<T>):Promise<T>{
    let lease;try{lease=await this.service.projectOperation(this.packageKey);}catch(cause){throw nativeError(cause);}
    await using lifetime=lease;
    let package_;try{package_=await accept(this.catalog,this.packageKey,NativeProfile.WritingProjects);}catch(cause){throw nativeError(cause);}
    let resources:Resources;
    try{resources=await Resources.load(this.catalog,package_);}catch(cause){
      if(!(cause instanceof RuntimePluginError))throw cause;
      throw WritingSubmissionError.fromNative(failure(cause.code,cause.message,this.packageKey));
    }
    let scope:null|{ok:true;value:ScopeResources}|{ok:false;error:ContextCatalogReadError}=null;
    if(scopeRequired){try{scope={ok:true,value:await ScopeResources.load(this.catalog,package_)};}catch(cause){
      if(!(cause instanceof ContextCatalogReadError))throw cause;scope={ok:false,error:cause};
    }}
    const reader=new Reader(resources,this.packageKey).withScope(scope);
    for(;;){
      let result:{ok:true;value:T}|{ok:false;error:unknown};
      try{result=await retention.spawn(async()=>{reader.begin();try{return {ok:true as const,value:await attempt(database,reader)};}catch(error){return {ok:false as const,error};}});}
      catch{throw WritingSubmissionError.fromSqlImmediate(prepareWorkerFailure(operation,true));}
      if(result.ok)return result.value;
      const error=result.error;
      if(error instanceof Flow&&error.kind==='need'){
        let decided;try{decided=await this.service.projectDecision(this.packageKey,error.need);}catch(cause){
          if(!(cause instanceof NativeHostError))throw cause;cause.operationId=operation;throw WritingSubmissionError.fromNative(cause);
        }
        try{reader.resolve(decided);}catch(cause){throw nativeError(cause);}
      }else if(error instanceof Flow&&error.kind==='fail'){
        throw WritingStorageError.sourceFailure(error.failure,reader.rejection(error.failure.cause));
      }else throw error;
    }
  }
  contextCatalogResources(){return catalog.loadContextResources(this,ManuscriptCatalogLoad);}
  scopeResources(){return catalog.loadContextResources(this,ScopeResources.load);}
  loadContextResources<T>(load:(catalog:RuntimePluginCatalog,package_:RuntimePluginPackage)=>Promise<T>){return catalog.loadContextResources(this,load);}
  readContext<T>(store:import('../../storage/app-store.mts').AppStore,operation:string,mode:import('../../data-interface/index.mts').ContextReadMode,read:Parameters<typeof readContext<T>>[4]){return readContext(this,store,operation,mode,read);}
}
const ManuscriptCatalogLoad=catalog.ManuscriptCatalogResources.load;
function needsScope(resources:readonly import('../../agent/context-session/sources.mts').Resource[]):boolean{return resources.some(resource=>resource.kind==='manuscript');}
function nativeError(cause:unknown):WritingSubmissionError{if(!(cause instanceof NativeHostError))throw cause;return WritingSubmissionError.fromNative(cause);}
