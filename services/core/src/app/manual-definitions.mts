// Original manual definition/history routes and CaptureCommandError conversion.
import type {AppStore} from '../storage/index.mts';
import {AiError} from '../ai/error.mts';
import {CaptureCommandError} from '../ai/knowledge-contracts.mts';
import type {DefinitionClaimDraft,ResearchObjectRevision} from '@research-assistant/workbench-backend-sdk/knowledge-promotion/manual';
import type {DefinitionClaim} from '@research-assistant/workbench-backend-sdk/knowledge-promotion/models';
export async function saveDefinitionClaim(store:AppStore,draft:DefinitionClaimDraft):Promise<DefinitionClaim>{const binding=store.nativeNoteTrace();if(binding!==null){try{return await binding.service.saveDefinition(store,binding.packageKey,draft);}catch(cause){throw CaptureCommandError.from(cause);}}throw CaptureCommandError.from(new AiError('CapabilityUnavailable','native.source.concepts'));}
export async function listDefinitionClaims(store:AppStore,conceptId:string):Promise<DefinitionClaim[]>{const binding=store.nativeNoteTrace();if(binding!==null){try{return await binding.service.listDefinitions(store,binding.packageKey,conceptId);}catch(cause){throw CaptureCommandError.from(cause);}}throw CaptureCommandError.from(new AiError('CapabilityUnavailable','native.source.concepts'));}
export async function listResearchObjectRevisions(store:AppStore,objectKind:string,objectId:string):Promise<ResearchObjectRevision[]>{const binding=store.nativeNoteTrace();if(binding!==null){try{return await binding.service.listKnowledgeRevisions(store,binding.packageKey,objectKind,objectId);}catch(cause){throw CaptureCommandError.from(cause);}}throw CaptureCommandError.from(new AiError('CapabilityUnavailable','native.source.concepts'));}
