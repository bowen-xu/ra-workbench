// Original core/runtime_plugins/writing_projects/metadata.rs, Workbench c54f796.
import type {SharedDatabase} from '../../data-interface/database.mts';
import {DataError} from '../../data-interface/error.mts';
import {PluginDataError} from '../../data-interface/plugin-resources.mts';
import type {AppStore} from '../../storage/app-store.mts';
import {RuntimePluginError,type RuntimePluginCatalog} from '../index.mts';
import {NativeHostError,NativeProfile,type NativePreviewService} from '../native/index.mts';
import {accept} from '../native/package.mts';
import {rejectionCode,rejectionMessage,type Manuscript,type UpdateManuscriptRequest} from '@research-assistant/workbench-backend-sdk/writing-project';
import {readTextFile} from '../../scoped-text-files/legacy.mts';
import {WritingError} from '../../agent/writing-error.mts';
import {failure,dataFailure,decidedFailure,projectReply} from './index.mts';
import {ProjectReadResources} from './resources.mts';
import {MetadataResource} from './metadata/resources.mts';
export * as resources from './metadata/resources.mts';

export function updateRuntimeManuscript(store:AppStore,service:NativePreviewService,catalog:RuntimePluginCatalog,key:string,request:UpdateManuscriptRequest){return updateProject(store.sharedAgentConnection(),store.manuscriptDirectory(),service,catalog,key,request);}
async function worker<Value>(key:string,message:string,operation:()=>Promise<Value>,options:{code?:string;unknownOutcome?:boolean}={}):Promise<Value>{
 try{return await operation();}catch(cause){if(cause instanceof NativeHostError)throw cause;const error=failure(options.code??'storage_error',message,key);if(options.unknownOutcome)error.saveOutcome={status:'unknown'};throw error;}
}
async function lock(database:SharedDatabase,key:string){try{return await database.lock();}catch(cause){if(cause instanceof DataError)throw failure('storage_error',cause.message,key);throw cause;}}
function dataError(cause:unknown):NativeHostError{if(!(cause instanceof PluginDataError))throw cause;return dataFailure(cause);}

export async function updateProject(database:SharedDatabase,directory:string,service:NativePreviewService,catalog:RuntimePluginCatalog,key:string,request:UpdateManuscriptRequest):Promise<Manuscript>{
 const id=request.manuscriptId.trim();
 try{
  using operation=await service.projectOperation(key);
  const {reads,write}=await worker(key,'写作工程元数据资源核对任务未完成。',async()=>{
   const package_=await accept(catalog,key,NativeProfile.WritingProjects);
   try{return {reads:await ProjectReadResources.load(catalog,package_),write:await MetadataResource.load(catalog,package_)};}
   catch(cause){if(cause instanceof RuntimePluginError)throw failure(cause.code,cause.message,key);throw cause;}
  },{code:'plugin_host_accept_failed'});
  if(request.rootPath!==null){
   const rootPath=request.rootPath;
   await worker(key,'稿件根文件读取任务未完成。',async()=>{try{await readTextFile(directory,id,rootPath);}catch(cause){const error=WritingError.from(cause);throw failure(error.code(),error.message,key);}});
   const {output,instanceId,requestId}=await service.projectDecision(key,{kind:'checkRootKind',relativePath:request.rootPath});
   if(output.decision.kind==='rejected')throw decidedFailure(rejectionCode(output.decision.reason),rejectionMessage(output.decision.reason),key,instanceId,requestId);
   if(output.decision.kind!=='rootKindAccepted'||output.decision.relativePath!==request.rootPath)throw decidedFailure('plugin_host_response_mismatch','稿件根文件种类核对未保持原路径。',key,instanceId,requestId);
  }
  const captured=await worker(key,'稿件元数据读取任务未完成。',async()=>{await using db=await lock(database,key);try{return await reads.get(db.raw,id);}catch(cause){throw dataError(cause);}});
  const {output,instanceId,requestId}=await service.projectDecision(key,{kind:'prepareUpdate',request,manuscript:captured});
  let metadata;
  if(output.decision.kind==='metadata'&&output.decision.manuscriptId===id){if(output.decision.decision.kind==='ready')metadata=output.decision.decision.metadata;else throw decidedFailure(rejectionCode(output.decision.decision.reason),rejectionMessage(output.decision.decision.reason),key,instanceId,requestId);}
  else if(output.decision.kind==='rejected')throw decidedFailure(rejectionCode(output.decision.reason),rejectionMessage(output.decision.reason),key,instanceId,requestId);
  else throw decidedFailure('plugin_host_response_mismatch','稿件元数据准备未保持原身份。',key,instanceId,requestId);
  let saved;
  try{
   saved=await worker(key,'稿件元数据更新结果未知；请按原稿件标识核对。',async()=>{
    await using db=await lock(database,key);
    try{await reads.recheck(db.raw,id,captured);}catch(cause){throw dataError(cause);}
    let changed:bigint;
    try{changed=await write.write(db.raw,id,metadata);}
    catch(cause){if(!(cause instanceof PluginDataError))throw cause;if(db.raw.inTransaction)db.requireRecovery();const error=dataFailure(cause);error.saveOutcome={status:'unknown'};throw error;}
    try{return {rows:await reads.get(db.raw,id),changed};}
    catch(cause){const error=dataError(cause);error.saveOutcome=changed===0n?{status:'unknown'}:{status:'committed',itemId:id};throw error;}
   },{unknownOutcome:true});
  }catch(cause){if(!(cause instanceof NativeHostError))throw cause;cause.instanceId=instanceId;cause.requestId=requestId;throw cause;}
  try{return projectReply(key,await service.projectDecision(key,{kind:'getProject',manuscriptId:id,rows:saved.rows}));}
  catch(cause){if(!(cause instanceof NativeHostError))throw cause;cause.saveOutcome=saved.changed===0n?{status:'unknown'}:{status:'committed',itemId:id};throw cause;}
 }catch(cause){
  const error=cause instanceof NativeHostError?cause:failure('storage_error','稿件元数据更新任务未能结算；请按原稿件标识核对。',key);
  error.operationId=id;error.saveOutcome??={status:cause instanceof NativeHostError?'notStarted':'unknown'};throw error;
 }
}
