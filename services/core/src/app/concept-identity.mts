// Original identity command/output checks; no static fallback is introduced.
import type {AppStore} from '../storage/index.mts';
import type {LiteratureTraceService} from '../runtime-plugins/literature-trace/service.mts';
import {NativeHostError,NativeProfile} from '../runtime-plugins/native/index.mts';
import {KnowledgeRouteError} from '../ai/knowledge-contracts.mts';
import type {IdentityRequestV1,IdentityOutputV1,ConceptMergeDraft,ConceptSplitDraft} from '@research-assistant/workbench-backend-sdk/knowledge-promotion/identity';
async function selected(store:AppStore,request:IdentityRequestV1):Promise<IdentityOutputV1>{const binding=store.nativeNoteTrace();if(binding!==null){try{return await binding.service.conceptIdentity(store,binding.packageKey,request);}catch(cause){throw KnowledgeRouteError.from(cause);}}throw KnowledgeRouteError.from(NativeHostError.forProfile(NativeProfile.NoteTraceDecision,'capability_unavailable','literature_library.concepts 不可用。'));}
function mismatch(){return KnowledgeRouteError.from(NativeHostError.forProfile(NativeProfile.NoteTraceDecision,'plugin_host_response_mismatch','概念身份回复种类不匹配。'));}
export async function previewConceptMerge(store:AppStore,draft:ConceptMergeDraft){const output=await selected(store,{kind:'preview',draft});if(output.kind!=='impact')throw mismatch();return output.impact;}
export async function mergeConcepts(store:AppStore,draft:ConceptMergeDraft){const output=await selected(store,{kind:'merge',draft});if(output.kind!=='event')throw mismatch();return output.event;}
export async function splitConcepts(store:AppStore,draft:ConceptSplitDraft){const output=await selected(store,{kind:'split',draft});if(output.kind!=='event')throw mismatch();return output.event;}
export async function listConceptIdentityEvents(store:AppStore){const output=await selected(store,{kind:'list'});if(output.kind!=='events')throw mismatch();return output.events;}
export function applyRuntimeConceptIdentity(store:AppStore,service:LiteratureTraceService,packageKey:string,request:IdentityRequestV1){return service.conceptIdentity(store,packageKey,request);}
