// Original desktop adapters forward the same owned host/database service and check the exact result kind.
import type {AppStore} from '../../storage/index.mts';
import type {LiteratureTraceService} from '../literature-trace/service.mts';
import {NativeHostError} from '../native/diagnostics.mts';
import {NativeProfile} from '../native/profile.mts';
export async function listRuntimeDuplicateCandidates(store:AppStore,service:LiteratureTraceService,packageKey:string){const result=await service.reviewDuplicates(store.sharedAgentConnection(),packageKey,{kind:'Candidates'});if(result.kind==='Candidates')return result.items;throw NativeHostError.forProfile(NativeProfile.NoteTraceDecision,'plugin_host_response_mismatch','重复候选结果种类不匹配。');}
export async function listRuntimeMergeOperations(store:AppStore,service:LiteratureTraceService,packageKey:string){const result=await service.reviewDuplicates(store.sharedAgentConnection(),packageKey,{kind:'History'});if(result.kind==='History')return result.items;throw NativeHostError.forProfile(NativeProfile.NoteTraceDecision,'plugin_host_response_mismatch','合并历史结果种类不匹配。');}
export async function decideRuntimeDuplicateCandidate(store:AppStore,service:LiteratureTraceService,packageKey:string,candidateId:string,decision:string){const result=await service.reviewDuplicates(store.sharedAgentConnection(),packageKey,{kind:'Decide',request:{candidateId,decision}});if(result.kind!=='Decided')throw NativeHostError.forProfile(NativeProfile.NoteTraceDecision,'plugin_host_response_mismatch','重复项审核结果种类不匹配。');}
