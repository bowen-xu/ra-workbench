// Original desktop command adapters; the service owns finite package validation and physical writes.
import type {Concept,ConceptDraft} from '@research-assistant/workbench-backend-sdk/concepts';
import type {ConceptCaptureDraft,ConceptCaptureResult} from '@research-assistant/workbench-backend-sdk/knowledge-promotion/capture';
import type {AppStore} from '../../storage/index.mts';
import type {LiteratureTraceService} from '../literature-trace/service.mts';
import {NativeHostError} from '../native/diagnostics.mts';
import {NativeProfile} from '../native/profile.mts';
import {CaptureCommandError} from '../../ai/knowledge-contracts.mts';
export async function searchRuntimeResearchConcepts(store:AppStore,service:LiteratureTraceService,packageKey:string,query:string):Promise<Concept[]>{const result=await service.concepts(store.sharedAgentConnection(),packageKey,{kind:'search',query});if(result.kind==='concepts')return result.concepts;throw mismatch();}
export async function saveRuntimeResearchConcept(store:AppStore,service:LiteratureTraceService,packageKey:string,draft:ConceptDraft):Promise<Concept>{const result=await service.concepts(store.sharedAgentConnection(),packageKey,{kind:'save',draft});if(result.kind==='concept')return result.concept;throw mismatch();}
function mismatch(){return NativeHostError.forProfile(NativeProfile.NoteTraceDecision,'plugin_host_response_mismatch','概念结果种类与本次调用不匹配。');}
export async function captureRuntimeResearchConceptUsage(store:AppStore,service:LiteratureTraceService,packageKey:string,draft:ConceptCaptureDraft):Promise<ConceptCaptureResult>{try{return await service.captureConcept(store,packageKey,draft);}catch(cause){throw CaptureCommandError.from(cause);}}
