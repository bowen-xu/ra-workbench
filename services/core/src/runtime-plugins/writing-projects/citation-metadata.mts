// Original core/runtime_plugins/writing_projects/citation_metadata.rs, Workbench c54f796.
import {isDeepStrictEqual} from 'node:util';
import type {SharedDatabase} from '../../data-interface/database.mts';
import type {AppStore} from '../../storage/app-store.mts';
import type {PluginDataError} from '../../data-interface/plugin-resources.mts';
import type {RuntimePluginCatalog} from '../index.mts';
import {NativeHostError,NativeProfile,type NativePreviewService} from '../native/index.mts';
import {accept} from '../native/package.mts';
import type {CitationBinding,BibliographyStatus} from '@research-assistant/workbench-backend-sdk/writing-project';
import type {CitationMetadataKind,Input,Decision} from '@research-assistant/workbench-backend-sdk/writing-project/operations';
import {rejectionCode,rejectionMessage} from '@research-assistant/workbench-backend-sdk/writing-project/operations';
import {ProjectReadResources} from './resources.mts';
import {Resources} from './citation-metadata/resources.mts';
import {failure,dataFailure,decidedFailure} from './index.mts';
export async function listRuntimeManuscriptCitationBindings(store:AppStore,service:NativePreviewService,catalog:RuntimePluginCatalog,key:string,id:string):Promise<readonly CitationBinding[]>{const result=await readMetadata(store.sharedAgentConnection(),service,catalog,key,id,'bindings');if(result.kind!=='citationBindings')throw new Error('readMetadata validates response kind');return result.items;}
export async function getRuntimeManuscriptBibliographyStatus(store:AppStore,service:NativePreviewService,catalog:RuntimePluginCatalog,key:string,id:string):Promise<BibliographyStatus>{const result=await readMetadata(store.sharedAgentConnection(),service,catalog,key,id,'bibliographyStatus');if(result.kind!=='bibliographyStatus')throw new Error('readMetadata validates response kind');return result.status;}
export async function readMetadata(database:SharedDatabase,service:NativePreviewService,catalog:RuntimePluginCatalog,key:string,manuscriptId:string,kind:CitationMetadataKind):Promise<Decision>{const package_=accept(catalog,key,NativeProfile.WritingProjects);let projects:ProjectReadResources,metadata:Resources;try{projects=await ProjectReadResources.load(catalog,package_);metadata=await Resources.load(catalog,package_,kind);}catch(cause){const error=cause as {code:string;message:string};throw failure(error.code,error.message,key);}const id=manuscriptId.trim();let input:Input;{let db;try{db=await database.lock();}catch(cause){throw failure('storage_error',String(cause),key);}try{const manuscript=await projects.get(db.raw,id),data=manuscript.rows.length===0?null:await metadata.read(db.raw,id);input={kind:'citationMetadata',metadataKind:kind,manuscriptId:id,manuscript,data};}catch(cause){throw dataFailure(cause as PluginDataError);}finally{await db.close();}}
  const {output,instanceId,requestId}=await service.projectDecision(key,input),mismatch=()=>decidedFailure('plugin_host_response_mismatch','写作书目结果未保持原读取身份。',key,instanceId,requestId);if(!isDeepStrictEqual(output.input,input))throw mismatch();const decision=output.decision,valid=decision.kind==='citationBindings'&&kind==='bindings'?decision.items.every(item=>item.manuscriptId===id):decision.kind==='bibliographyStatus'&&kind==='bibliographyStatus'||decision.kind==='rejected';if(!valid)throw mismatch();
  try{let db;try{db=await database.lock();}catch(cause){throw failure('storage_error',String(cause),key);}try{await projects.recheck(db.raw,id,input.manuscript);if(input.data!==null)await metadata.recheck(db.raw,id,input.data);}catch(cause){throw dataFailure(cause as PluginDataError);}finally{await db.close();}}catch(cause){const error=cause as NativeHostError;error.instanceId=instanceId;error.requestId=requestId;throw error;}if(decision.kind==='rejected')throw decidedFailure(rejectionCode(decision.reason),rejectionMessage(decision.reason),key,instanceId,requestId);return decision;
}
