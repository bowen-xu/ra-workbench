// Original three finite command adapters. Desktop argument decoding keeps the public SDK's one DTO producer.
import type {Claim,EvidenceLink} from '@research-assistant/workbench-backend-sdk/evidence';
import type {ClaimDraft,EvidenceLinkDraft,NewEvidenceDraft} from '@research-assistant/workbench-backend-sdk/evidence-write';
import type {AppStore} from '../../storage/index.mts';
import type {LiteratureTraceService} from '../literature-trace/service.mts';
import {NativeHostError} from '../native/diagnostics.mts';
import {NativeProfile} from '../native/profile.mts';
export async function saveRuntimeEvidenceClaim(store:AppStore,service:LiteratureTraceService,packageKey:string,draft:ClaimDraft):Promise<Claim>{const result=await service.evidenceWrite(store.sharedAgentConnection(),packageKey,{kind:'save',draft});if(result.kind==='claim')return result.claim;throw mismatch();}
export async function linkRuntimeClaimToAnchor(store:AppStore,service:LiteratureTraceService,packageKey:string,draft:EvidenceLinkDraft):Promise<EvidenceLink>{const result=await service.evidenceWrite(store.sharedAgentConnection(),packageKey,{kind:'link',draft});if(result.kind==='link')return result.link;throw mismatch();}
export async function createRuntimeClaimWithEvidence(store:AppStore,service:LiteratureTraceService,packageKey:string,claim:ClaimDraft,evidence:NewEvidenceDraft):Promise<Claim>{const result=await service.evidenceWrite(store.sharedAgentConnection(),packageKey,{kind:'create',claim,evidence});if(result.kind==='claim')return result.claim;throw mismatch();}
function mismatch(){return NativeHostError.forProfile(NativeProfile.NoteTraceDecision,'plugin_host_response_mismatch','人工观点与证据结果与本次调用不匹配。');}
