// Original core/runtime_plugins/writing_projects/creation.rs, Workbench c54f796.
import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {dataFailure,decidedFailure,failure,projectReply,sqlError} from './index.mts';
import {ProjectReadResources} from './resources.mts';
import {CreationResources} from './creation/resources.mts';
import type {SharedDatabase} from '../../data-interface/database.mts';
import {PluginDataError,type PreparedDataRead} from '../../data-interface/plugin-resources.mts';
import {DataError} from '../../data-interface/error.mts';
import {run as guarded} from '../../data-interface/guarded-transaction.mts';
import {OwnedTransaction} from '../../hbs-storage/boundary.mts';
import type {Connection} from '../../storage/connection.mts';
import type {AppStore} from '../../storage/app-store.mts';
import {RuntimePluginError,type RuntimePluginCatalog} from '../index.mts';
import {SafeDatabaseError,NativeHostError,NativeProfile,type NativePreviewService} from '../native/index.mts';
import {accept} from '../native/package.mts';
import * as legacy from '../../scoped-text-files/legacy.mts';
import {WritingError} from '../../agent/writing-error.mts';
import {STANDALONE_PROJECT_ID,rejectionCode,rejectionMessage,type CreationPlan,type ManuscriptDraft} from '@research-assistant/workbench-backend-sdk/writing-project';
import type {DataRows} from '@research-assistant/workbench-backend-sdk/data';
import {captureResult,unwrap,type Result} from './files/checkpoints.mts';

export function createRuntimeManuscript(store:AppStore,service:NativePreviewService,catalog:RuntimePluginCatalog,key:string,draft:ManuscriptDraft){return createProject(store.sharedAgentConnection(),store.manuscriptDirectory(),service,catalog,key,draft,randomUUID());}

/** Result errors keep their identity; an unwound original blocking task has its own diagnostic. */
async function worker<Value>(key:string,message:string,operation:()=>Promise<Value>,options:{code?:string;unknownOutcome?:boolean}={}):Promise<Value>{
 try{return await operation();}catch(cause){if(cause instanceof NativeHostError)throw cause;const error=failure(options.code??'storage_error',message,key);if(options.unknownOutcome)error.saveOutcome={status:'unknown'};throw error;}
}
async function lock(database:SharedDatabase,key:string){try{return await database.lock();}catch(cause){if(cause instanceof DataError)throw failure('storage_error',cause.message,key);throw cause;}}
function dataError(cause:unknown):NativeHostError{if(!(cause instanceof PluginDataError))throw cause;return dataFailure(cause);}
function isSqlFailure(cause:unknown):cause is Error&{errno:number;code:string}{return cause instanceof Error&&'errno' in cause&&typeof cause.errno==='number'&&'code' in cause&&typeof cause.code==='string'&&cause.code.startsWith('SQLITE_');}
function sqlFailure(key:string,phase:string,cause:unknown):NativeHostError{if(!isSqlFailure(cause))throw cause;return sqlError(key,phase,cause);}

export async function createProject(database:SharedDatabase,directory:string,service:NativePreviewService,catalog:RuntimePluginCatalog,key:string,draft:ManuscriptDraft,id:string){
 try{
  using operation=await service.projectOperation(key);
  const {reads,writes}=await worker(key,'写作工程资源核对任务未完成。',async()=>{
   const package_=await accept(catalog,key,NativeProfile.WritingProjects);
   try{return {reads:await ProjectReadResources.load(catalog,package_),writes:await CreationResources.load(catalog,package_)};}
   catch(cause){if(cause instanceof RuntimePluginError)throw failure(cause.code,cause.message,key);throw cause;}
  },{code:'plugin_host_accept_failed'});
  const requestedProject=draft.projectId?.trim()||null;
  const parent=await worker(key,'写作工程归属读取任务未完成。',async()=>{
   await using db=await lock(database,key);
   return unwrap(await guarded(db,async connection=>{
    let commitFailed=false;
    const result=await captureResult(async()=>{
     let owned:OwnedTransaction;try{owned=await OwnedTransaction.begin(connection);}catch(cause){throw sqlFailure(key,'begin',cause);}
     await using tx=owned;
     let captured:PreparedDataRead|null;try{captured=requestedProject===null?null:await writes.captureParent(connection,requestedProject);}catch(cause){throw dataError(cause);}
     try{await tx.commit();}catch(cause){commitFailed=true;throw sqlFailure(key,'read-commit',cause);}
     return captured;
    });
    return {value:result,unknown:commitFailed||connection.inTransaction};
   }));
  });
  const prepared=await service.projectDecision(key,{kind:'prepareCreation',manuscriptId:id,draft});
  let decision=prepared.output.decision;
  if(decision.kind==='rejected')throw decidedFailure(rejectionCode(decision.reason),rejectionMessage(decision.reason),key,prepared.instanceId,prepared.requestId);
  if(decision.kind!=='creation'||!planMatches(decision.plan,id,draft,requestedProject))throw decidedFailure('plugin_host_response_mismatch','写作工程创建准备未保持原身份与参数。',key,prepared.instanceId,prepared.requestId);
  const plan=decision.plan,verified=await service.projectDecision(key,{kind:'verifyCreation',plan,projectExists:parent?.rows()??{rows:[]}});
  decision=verified.output.decision;
  if(decision.kind==='rejected')throw decidedFailure(rejectionCode(decision.reason),rejectionMessage(decision.reason),key,verified.instanceId,verified.requestId);
  if(decision.kind!=='creation'||!isDeepStrictEqual(decision.plan,plan))throw decidedFailure('plugin_host_response_mismatch','写作工程归属核对未保持原计划。',key,verified.instanceId,verified.requestId);
  let rows:DataRows;
  try{
   rows=await worker(key,'写作工程创建结果未知；请按原稿件标识核对。',async()=>{
    await using db=await lock(database,key);
    return unwrap(await guarded(db,connection=>persist(connection,directory,reads,writes,plan,parent,key)));
   },{unknownOutcome:true});
  }catch(cause){if(!(cause instanceof NativeHostError))throw cause;cause.instanceId=verified.instanceId;cause.requestId=verified.requestId;throw cause;}
  try{return projectReply(key,await service.projectDecision(key,{kind:'getProject',manuscriptId:id,rows}));}
  catch(cause){if(!(cause instanceof NativeHostError))throw cause;cause.saveOutcome={status:'committed',itemId:id};throw cause;}
 }catch(cause){
  const error=cause instanceof NativeHostError?cause:failure('storage_error','写作工程创建任务未能结算；请按原稿件标识核对。',key);
  error.operationId=id;error.saveOutcome??={status:cause instanceof NativeHostError?'notStarted':'unknown'};throw error;
 }
}

export function planMatches(plan:CreationPlan,id:string,draft:ManuscriptDraft,project:string|null){const scope=project===null?plan.scope.kind==='standalone'&&plan.scope.projectId===STANDALONE_PROJECT_ID:plan.scope.kind==='existing'&&plan.scope.projectId===project;const metadata=plan.metadata.kind==='ready'&&plan.initialTemplate!==null?plan.metadata.metadata.title===draft.title.trim()&&plan.metadata.metadata.rootPath===(draft.rootPath??'main.tex'):plan.metadata.kind==='rejected'&&plan.initialTemplate===null;return plan.manuscriptId===id&&scope&&metadata;}

async function persist(connection:Connection,directory:string,reads:ProjectReadResources,writes:CreationResources,plan:CreationPlan,parent:PreparedDataRead|null,key:string):Promise<{value:Result<DataRows>;unknown:boolean}>{
 try{await connection.exec('BEGIN DEFERRED');}catch(cause){return {value:{ok:false,error:sqlFailure(key,'begin',cause)},unknown:connection.inTransaction};}
 // Original transaction uses DropBehavior::Ignore: unknown unwinds must not fake settlement.
 let templateWritten=false;
 const result=await captureResult(async()=>{
  try{if(parent)await parent.recheckIn(connection);if(plan.scope.kind==='standalone')await writes.standalone(connection,plan.scope.projectId);}catch(cause){throw dataError(cause);}
  if(plan.metadata.kind==='rejected')throw failure(rejectionCode(plan.metadata.reason),rejectionMessage(plan.metadata.reason),key);
  const metadata=plan.metadata.metadata;
  let rows:DataRows;try{await writes.insert(connection,plan,metadata);rows=await reads.get(connection,plan.manuscriptId);}catch(cause){throw dataError(cause);}
  if(rows.rows.length===0)throw failure(rejectionCode('manuscriptNotFound'),rejectionMessage('manuscriptNotFound'),key);
  const initial=plan.initialTemplate;if(initial===null)throw failure('plugin_host_response_mismatch','写作创建计划缺少原模板。',key);
  const bytes=new TextEncoder().encode(initial.content);
  try{const root=legacy.manuscriptSourceDirectory(directory,plan.manuscriptId),destination=path.join(root,legacy.validateRelativePath(metadata.rootPath));await fs.mkdir(path.dirname(destination),{recursive:true});await legacy.atomicWrite(destination,bytes);}
  catch(cause){const error=WritingError.from(cause);try{await writes.delete(connection,plan.manuscriptId);}catch(cleanup){if(!(cleanup instanceof PluginDataError))throw cleanup;}throw failure(error.code(),error.message,key);}
  templateWritten=true;
  try{await writes.index(connection,plan.manuscriptId,metadata.rootPath,initial.kind,bytes.length,legacy.sha256(bytes));}catch(cause){throw dataError(cause);}
  return rows;
 });
 let error:NativeHostError,unknown=false,rollbackError:SafeDatabaseError|null=null;
 if(result.ok){
  try{await connection.exec('COMMIT');return {value:{ok:true,value:result.value},unknown:false};}
  catch(cause){error=sqlFailure(key,'commit',cause);if(!connection.inTransaction)unknown=true;else{const rollback=await rollbackResult(connection);unknown=rollback.unknown;rollbackError=rollback.error;}}
 }else{error=result.error;const rollback=await rollbackResult(connection);unknown=rollback.unknown;rollbackError=rollback.error;}
 if(templateWritten)try{await fs.rm(legacy.manuscriptSourceDirectory(directory,plan.manuscriptId),{recursive:true});}catch(cause){WritingError.from(cause);}
 error.saveOutcome={status:unknown?'unknown':'rolledBack'};error.saveRollbackError=rollbackError;
 return {value:{ok:false,error},unknown};
}
async function rollbackResult(connection:Connection):Promise<{unknown:boolean;error:SafeDatabaseError|null}>{
 try{await connection.exec('ROLLBACK');return !connection.inTransaction?{unknown:false,error:null}:{unknown:true,error:SafeDatabaseError.invariant('writing_creation_transaction_unsettled','rollback')};}
 catch(cause){if(!isSqlFailure(cause))throw cause;return {unknown:true,error:SafeDatabaseError.sql('rollback',cause)};}
}
