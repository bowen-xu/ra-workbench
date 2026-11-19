// Original core/runtime_plugins/writing_projects/status.rs, Workbench c54f796.
import type {SharedDatabase} from '../../data-interface/database.mts';
import type {AppStore} from '../../storage/app-store.mts';
import type {PluginDataError} from '../../data-interface/plugin-resources.mts';
import type {RuntimePluginCatalog} from '../index.mts';
import {NativeHostError,NativeProfile,type NativePreviewService} from '../native/index.mts';
import {accept} from '../native/package.mts';
import type {Manuscript} from '@research-assistant/workbench-backend-sdk/writing-project';
import {rejectionCode,rejectionMessage} from '@research-assistant/workbench-backend-sdk/writing-project';
import {failure,dataFailure,decidedFailure,projectReply} from './index.mts';
import {ProjectReadResources} from './resources.mts';
import {StatusResource} from './status/resources.mts';
export type StatusAction='Archive'|'Restore';
export function archiveRuntimeManuscript(store:AppStore,service:NativePreviewService,catalog:RuntimePluginCatalog,key:string,id:string){return changeStatus(store.sharedAgentConnection(),service,catalog,key,id,'Archive');}
export function restoreRuntimeManuscript(store:AppStore,service:NativePreviewService,catalog:RuntimePluginCatalog,key:string,id:string){return changeStatus(store.sharedAgentConnection(),service,catalog,key,id,'Restore');}
export async function changeStatus(database:SharedDatabase,service:NativePreviewService,catalog:RuntimePluginCatalog,key:string,manuscriptId:string,action:StatusAction):Promise<Manuscript>{const id=manuscriptId.trim();const accepted=(async()=>{await using operation=await service.projectOperation(key);const package_=await accept(catalog,key,NativeProfile.WritingProjects);let reads:ProjectReadResources,write:StatusResource;try{reads=await ProjectReadResources.load(catalog,package_);write=await StatusResource.load(catalog,package_,action);}catch(cause){const error=cause as {code:string;message:string};throw failure(error.code,error.message,key);}const {output,instanceId,requestId}=await service.projectDecision(key,{kind:'prepareStatus',manuscriptId:id});if(output.decision.kind==='rejected')throw decidedFailure(rejectionCode(output.decision.reason),rejectionMessage(output.decision.reason),key,instanceId,requestId);if(output.decision.kind!=='statusPrepared'||output.decision.manuscriptId!==id)throw decidedFailure('plugin_host_response_mismatch','写作状态准备未保持原稿件身份。',key,instanceId,requestId);
    let rows,changed:bigint;let db;try{db=await database.lock();}catch(cause){const error=failure('storage_error',String(cause),key);error.instanceId=instanceId;error.requestId=requestId;throw error;}try{try{changed=await write.write(db.raw,id);}catch(cause){if(db.raw.inTransaction)db.requireRecovery();const error=dataFailure(cause as PluginDataError);error.saveOutcome={status:'unknown'};error.instanceId=instanceId;error.requestId=requestId;throw error;}if(changed===0n)rows=null;else{try{rows=await reads.get(db.raw,id);}catch(cause){const error=dataFailure(cause as PluginDataError);error.saveOutcome={status:'committed',itemId:id};error.instanceId=instanceId;error.requestId=requestId;throw error;}}}finally{await db.close();}
    try{return projectReply(key,await service.projectDecision(key,{kind:'finishStatus',manuscriptId:id,affectedRows:changed,manuscript:rows}));}catch(cause){const error=cause as NativeHostError;error.saveOutcome=changed===0n?{status:'unknown'}:{status:'committed',itemId:id};throw error;}
  })();try{return await accepted;}catch(cause){const error=cause as NativeHostError;error.operationId=id;error.saveOutcome??={status:'notStarted'};throw error;}}
