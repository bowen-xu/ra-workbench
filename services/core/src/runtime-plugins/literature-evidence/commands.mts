// Original finite evidence read commands; matching the result never expands package SQL authority.
import type {Claim,EvidenceLink,SourceAnchorSummary} from '@research-assistant/workbench-backend-sdk/evidence';
import type {AppStore} from '../../storage/index.mts';
import type {LiteratureTraceService} from '../literature-trace/service.mts';
import {NativeHostError} from '../native/diagnostics.mts';
import {NativeProfile} from '../native/profile.mts';
export async function listRuntimeEvidenceClaims(store:AppStore,service:LiteratureTraceService,packageKey:string,projectId:string|null):Promise<Claim[]>{const result=await service.evidenceRead(store.sharedAgentConnection(),packageKey,{kind:'claims',projectId});if(result.kind==='claims')return result.claims;throw NativeHostError.forProfile(NativeProfile.NoteTraceDecision,'plugin_host_response_mismatch','证据读取结果不匹配。');}
export async function listRuntimeEvidenceSources(store:AppStore,service:LiteratureTraceService,packageKey:string,projectId:string|null):Promise<SourceAnchorSummary[]>{const result=await service.evidenceRead(store.sharedAgentConnection(),packageKey,{kind:'sources',projectId});if(result.kind==='sources')return result.sources;throw NativeHostError.forProfile(NativeProfile.NoteTraceDecision,'plugin_host_response_mismatch','证据读取结果不匹配。');}
export async function listRuntimeClaimEvidence(store:AppStore,service:LiteratureTraceService,packageKey:string,claimId:string):Promise<EvidenceLink[]>{const result=await service.evidenceRead(store.sharedAgentConnection(),packageKey,{kind:'links',claimId});if(result.kind==='links')return result.links;throw NativeHostError.forProfile(NativeProfile.NoteTraceDecision,'plugin_host_response_mismatch','证据读取结果不匹配。');}
