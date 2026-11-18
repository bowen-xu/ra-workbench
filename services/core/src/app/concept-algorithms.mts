// Original algorithm commands retain explicit Native routing and original route-error ownership.
import type {AppStore} from '../storage/index.mts';
import type {LiteratureTraceService} from '../runtime-plugins/literature-trace/service.mts';
import {NativeHostError,NativeProfile} from '../runtime-plugins/native/index.mts';
import {KnowledgeRouteError} from '../ai/knowledge-contracts.mts';
import type {SharedFoundationsDraft,ConceptAlgorithmRun} from '@research-assistant/workbench-backend-sdk/knowledge-promotion/algorithms';
export async function analyzeConceptEvolution(store:AppStore,conceptId:string):Promise<ConceptAlgorithmRun>{const binding=store.nativeNoteTrace();if(binding!==null){try{return await binding.service.conceptEvolution(store,binding.packageKey,conceptId);}catch(cause){throw KnowledgeRouteError.from(cause);}}throw unavailable('capability_unavailable','literature_library.concepts 不可用。');}
export async function getConceptAlgorithmRun(store:AppStore,runId:string):Promise<ConceptAlgorithmRun>{const binding=store.nativeNoteTrace();if(binding!==null){try{return await binding.service.conceptAlgorithmRun(store,binding.packageKey,runId);}catch(cause){throw KnowledgeRouteError.from(cause);}}throw unavailable('capability_unavailable','literature_library.concepts 不可用。');}
export function analyzeRuntimeConceptEvolution(store:AppStore,service:LiteratureTraceService,packageKey:string,conceptId:string){return service.conceptEvolution(store,packageKey,conceptId);}
export function getRuntimeConceptAlgorithmRun(store:AppStore,service:LiteratureTraceService,packageKey:string,runId:string){return service.conceptAlgorithmRun(store,packageKey,runId);}
function unavailable(code:string,message:string){return KnowledgeRouteError.from(NativeHostError.forProfile(NativeProfile.NoteTraceDecision,code,message));}
export async function analyzeSharedFoundations(store:AppStore,draft:SharedFoundationsDraft):Promise<ConceptAlgorithmRun>{const binding=store.nativeNoteTrace();if(binding!==null){try{return await binding.service.sharedFoundations(store,binding.packageKey,draft);}catch(cause){throw KnowledgeRouteError.from(cause);}}throw unavailable('capability_unavailable','literature_library.concepts 不可用。');}
export function analyzeRuntimeSharedFoundations(store:AppStore,service:LiteratureTraceService,packageKey:string,draft:SharedFoundationsDraft){return service.sharedFoundations(store,packageKey,draft);}
