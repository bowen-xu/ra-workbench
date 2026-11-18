// Original core/runtime_plugins/writing_projects/mod.rs, Workbench c54f796.
export * as citationMetadata from './citation-metadata.mts';
export * as compile from './compile/index.mts';
export * as context from './context.mts';
export * as creation from './creation.mts';
export * as files from './files.mts';
export * as hostResources from './host-resources.mts';
export * as metadata from './metadata.mts';
export * as recovery from './recovery.mts';
export * as sessions from './sessions.mts';
export * as status from './status.mts';
import type {SharedDatabase} from '../../data-interface/database.mts';
import type {PluginDataError} from '../../data-interface/plugin-resources.mts';
import type {AppStore} from '../../storage/app-store.mts';
import type {RuntimePluginCatalog} from '../index.mts';
import {NativeHostError,NativeProfile,SafeDatabaseError,type NativePreviewService,type DecidedProject} from '../native/index.mts';
import {accept} from '../native/package.mts';
import type {Input} from '@research-assistant/workbench-backend-sdk/writing-project/operations';
import {rejectionCode,rejectionMessage} from '@research-assistant/workbench-backend-sdk/writing-project/operations';
import type {Manuscript} from '@research-assistant/workbench-backend-sdk/writing-project';
import {ProjectReadResources} from './resources.mts';
export function failure(code:string,message:string,key:string):NativeHostError{return NativeHostError.forProfile(NativeProfile.WritingProjects,code,message).package(key);}
export function dataFailure(cause:PluginDataError):NativeHostError{const error=failure(cause.originalSqlFailure?'storage_error':cause.code,`${cause.message}：${cause.safeCause}`,cause.packageKey);error.dataError=cause;return error;}
export function decidedFailure(code:string,message:string,key:string,instanceId:string,requestId:string):NativeHostError{const error=failure(code,message,key);error.instanceId=instanceId;error.requestId=requestId;return error;}
export async function load(catalog:RuntimePluginCatalog,key:string):Promise<ProjectReadResources>{const package_=accept(catalog,key,NativeProfile.WritingProjects);try{return await ProjectReadResources.load(catalog,package_);}catch(cause){const error=cause as {code:string;message:string};throw failure(error.code,error.message,key);}}
export async function capture(database:SharedDatabase,resources:ProjectReadResources,key:string,id:string|null):Promise<Input>{let db;try{db=await database.lock();}catch(cause){throw failure('storage_error',String(cause),key);}try{if(id===null){try{return {kind:'listProjects',rows:await resources.list(db.raw)};}catch(cause){throw dataFailure(cause as PluginDataError);}}try{return {kind:'getProject',rows:await resources.get(db.raw,id),manuscriptId:id};}catch(cause){throw dataFailure(cause as PluginDataError);}}finally{await db.close();}}
export function listRuntimeManuscripts(store:AppStore,service:NativePreviewService,catalog:RuntimePluginCatalog,packageKey:string){return listProjects(store.sharedAgentConnection(),service,catalog,packageKey);}
export async function listProjects(database:SharedDatabase,service:NativePreviewService,catalog:RuntimePluginCatalog,packageKey:string):Promise<readonly Manuscript[]>{const resources=await load(catalog,packageKey),input=await capture(database,resources,packageKey,null),{output,instanceId,requestId}=await service.projectDecision(packageKey,input);if(output.decision.kind==='projects')return output.decision.items;if(output.decision.kind==='rejected')throw decidedFailure(rejectionCode(output.decision.reason),rejectionMessage(output.decision.reason),packageKey,instanceId,requestId);throw decidedFailure('plugin_host_response_mismatch','写作列表结果种类不匹配。',packageKey,instanceId,requestId);}
export function getRuntimeManuscript(store:AppStore,service:NativePreviewService,catalog:RuntimePluginCatalog,packageKey:string,manuscriptId:string){return getProject(store.sharedAgentConnection(),service,catalog,packageKey,manuscriptId);}
export async function getProject(database:SharedDatabase,service:NativePreviewService,catalog:RuntimePluginCatalog,packageKey:string,manuscriptId:string):Promise<Manuscript>{const resources=await load(catalog,packageKey),input=await capture(database,resources,packageKey,manuscriptId.trim());return projectReply(packageKey,await service.projectDecision(packageKey,input));}
export function projectReply(packageKey:string,{output,instanceId,requestId}:DecidedProject):Manuscript{if(output.input.kind!=='getProject'&&output.input.kind!=='finishStatus')throw decidedFailure('plugin_host_response_mismatch','写作工程投影未返回原读取或状态执行输入。',packageKey,instanceId,requestId);const id=output.input.manuscriptId;if(output.decision.kind==='project'&&output.decision.manuscript.id===id)return output.decision.manuscript;if(output.decision.kind==='rejected')throw decidedFailure(rejectionCode(output.decision.reason),rejectionMessage(output.decision.reason),packageKey,instanceId,requestId);throw decidedFailure('plugin_host_response_mismatch','写作工程结果种类不匹配。',packageKey,instanceId,requestId);}
export function sqlError(key:string,phase:string,cause:unknown):NativeHostError{const diagnostic=SafeDatabaseError.sql(phase,cause),error=failure('storage_error',String(diagnostic),key);error.saveDatabaseError=diagnostic;return error;}
