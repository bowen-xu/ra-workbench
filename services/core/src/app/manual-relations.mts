// Original relation commands route to one explicit Native instance and preserve native route diagnostics.
import type {AppStore} from '../storage/index.mts';
import type {LiteratureTraceService} from '../runtime-plugins/literature-trace/service.mts';
import {NativeHostError,NativeProfile} from '../runtime-plugins/native/index.mts';
import {KnowledgeRouteError} from '../ai/knowledge-contracts.mts';
import type {RelationAssertionDraft,RelationAssertion} from '@research-assistant/workbench-backend-sdk/knowledge-promotion/relation';
import type {RelationNodeSummary} from '@research-assistant/workbench-backend-sdk/knowledge-promotion/models';
export async function searchRelationNodes(store:AppStore,query:string):Promise<RelationNodeSummary[]>{const binding=store.nativeNoteTrace();if(binding!==null){try{return await binding.service.searchRelationNodes(store,binding.packageKey,query);}catch(cause){throw KnowledgeRouteError.from(cause);}}throw KnowledgeRouteError.from(NativeHostError.forProfile(NativeProfile.NoteTraceDecision,'capability_unavailable','literature_library.concepts 不可用。'));}
export function searchRuntimeRelationNodes(store:AppStore,service:LiteratureTraceService,packageKey:string,query:string){return service.searchRelationNodes(store,packageKey,query);}
export async function saveRelationAssertion(store:AppStore,draft:RelationAssertionDraft):Promise<RelationAssertion>{const binding=store.nativeNoteTrace();if(binding!==null){try{return await binding.service.saveRelation(store,binding.packageKey,draft);}catch(cause){throw KnowledgeRouteError.from(cause);}}throw KnowledgeRouteError.from(NativeHostError.forProfile(NativeProfile.NoteTraceDecision,'capability_unavailable','literature_library.concepts 不可用。'));}
export function saveRuntimeRelationAssertion(store:AppStore,service:LiteratureTraceService,packageKey:string,draft:RelationAssertionDraft){return service.saveRelation(store,packageKey,draft);}
export async function listRelationAssertions(store:AppStore,projectId:string|null):Promise<RelationAssertion[]>{const binding=store.nativeNoteTrace();if(binding!==null){try{return await binding.service.listRelations(store,binding.packageKey,projectId);}catch(cause){throw KnowledgeRouteError.from(cause);}}throw KnowledgeRouteError.from(NativeHostError.forProfile(NativeProfile.NoteTraceDecision,'capability_unavailable','literature_library.concepts 不可用。'));}
export function listRuntimeRelationAssertions(store:AppStore,service:LiteratureTraceService,packageKey:string,projectId:string|null){return service.listRelations(store,packageKey,projectId);}
