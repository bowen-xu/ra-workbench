// Original core/runtime_plugins/writing_projects/files/checkpoints.rs, Workbench c54f796.
import type {AppStore} from '../../../storage/app-store.mts';
import type {RuntimePluginCatalog} from '../../index.mts';
import type {NativePreviewService} from '../../native/index.mts';
import {NativeHostError} from '../../native/index.mts';
import type {CheckpointWrite,CheckpointRecord} from '@research-assistant/workbench-backend-sdk/writing-checkpoint';
import type {SaveOutcome} from '../../literature-catalog/save.mts';
import {operateFiles,type FileOperation,type FileResult} from '../files.mts';
import {failure} from '../index.mts';
import type {Resources} from './checkpoints/resources.mts';
import {checkpointList} from './checkpoints/list.mts';
import {checkpointSave} from './checkpoints/save.mts';
export {Resources} from './checkpoints/resources.mts';
export {recordMatches} from './checkpoints/decisions.mts';
export type CheckpointCall={kind:'List'}|{kind:'Save';write:CheckpointWrite};
export interface OutcomeState{value:SaveOutcome}
export class Origin {constructor(readonly instanceId:string,readonly requestId:string){}attach(error:NativeHostError):NativeHostError{if(error.instanceId==null&&error.requestId==null){error.instanceId=this.instanceId;error.requestId=this.requestId;}return error;}}
export interface Ready<T>{value:T;origin:Origin}
export type Result<T>={ok:true;value:T}|{ok:false;error:NativeHostError};
export interface Candidate<T>{rows:import('@research-assistant/workbench-backend-sdk/data').DataRows;result:Result<Ready<T>>}
export function origin<T>(result:Result<Ready<T>>):Origin|null{return result.ok?result.value.origin:result.error.instanceId!=null&&result.error.requestId!=null?new Origin(result.error.instanceId,result.error.requestId):null;}
export async function captureResult<T>(operation:()=>Promise<T>):Promise<Result<T>>{try{return {ok:true,value:await operation()};}catch(error){if(!(error instanceof NativeHostError))throw error;return {ok:false,error};}}
export function unwrap<T>(result:Result<T>):T{if(!result.ok)throw result.error;return result.value;}
export function checkpointMismatch(operation:FileOperation):NativeHostError{return failure('plugin_host_response_mismatch','写作检查点决策与原请求或实际读取不匹配。',operation.key);}
export async function checkpoints(operation:FileOperation,call:CheckpointCall,resources:Resources,outcome:OutcomeState):Promise<Extract<FileResult,{kind:'Checkpoints'|'Checkpoint'}>>{return call.kind==='List'?{kind:'Checkpoints',records:await checkpointList(operation,resources)}:{kind:'Checkpoint',record:await checkpointSave(operation,resources,call.write,outcome)};}
export async function saveRuntimeWritingDocumentCheckpoint(store:AppStore,service:NativePreviewService,catalog:RuntimePluginCatalog,key:string,write:CheckpointWrite):Promise<CheckpointRecord>{const result=await operateFiles(store.clone(),service,catalog,key,write.checkpoint.manuscriptId,{kind:'Checkpoint',call:{kind:'Save',write}});if(result.kind!=='Checkpoint')throw failure('plugin_host_response_mismatch','写作检查点保存未返回原记录。',key);return result.record;}
export async function listRuntimeWritingDocumentCheckpoints(store:AppStore,service:NativePreviewService,catalog:RuntimePluginCatalog,key:string,id:string):Promise<readonly CheckpointRecord[]>{const result=await operateFiles(store.clone(),service,catalog,key,id,{kind:'Checkpoint',call:{kind:'List'}});if(result.kind!=='Checkpoints')throw failure('plugin_host_response_mismatch','写作检查点读取未返回原记录。',key);return result.records;}
