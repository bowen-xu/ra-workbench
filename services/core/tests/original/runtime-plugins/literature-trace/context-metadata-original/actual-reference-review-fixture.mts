import {requiredValue as requireFixtureValue} from "../../../serde-value.mts";
import {fromJson} from '../../../serde-value.mts';
import {type MutableDto, copyDto} from '../../../serde-value.mts';
/** Complete original execution/review.rs decoded/draft/record and acceptance.rs helpers. */
import {randomUUID} from 'node:crypto';
import {CandidatePayloadSerde} from '@research-assistant/workbench-backend-sdk/candidate-contracts';import {candidatePayloadCitationReferences} from '@research-assistant/workbench-backend-sdk/candidate-contracts';
import type {AiCandidate,AiCitationAssessmentDraft,AiReviewDecisionDraft} from '@research-assistant/workbench-backend-sdk/candidate-review/contracts';
import {ReviewFacts,currentPayloadSource} from '../../../../../src/ai/review-support.mts';
import {Fixture,withDb,rowValues} from './actual-matrix-fixture.mts';
export {generated} from './actual-reference-generation-fixture.mts';
export function decoded(candidate:AiCandidate){const[value]=currentPayloadSource(candidate);return fromJson(CandidatePayloadSerde,value);}
export function citationDraft(candidate:AiCandidate,statement:string,key:string):MutableDto<AiCitationAssessmentDraft>{return copyDto<AiCitationAssessmentDraft>({candidateId:candidate.id,candidateRevision:candidate.currentRevision,statementId:statement,evidenceItemId:requireFixtureValue(candidate.evidenceBundle.items[0]).id,expectedAssessmentRevision:0n,semanticRelation:'supports',rationale:'  Synthetic source reviewed.  ',idempotencyKey:key});}
export const record=(f:Fixture,key:string,draft:AiCitationAssessmentDraft)=>f.service.recordCandidateCitationAssessment(f.store.clone(),key,draft);
export function reviewDraft(candidate:AiCandidate,action:string,key:string):MutableDto<AiReviewDecisionDraft>{return copyDto<AiReviewDecisionDraft>({candidateId:candidate.id,candidateRevision:candidate.currentRevision,action,rationale:'  Synthetic source checked.  ',idempotencyKey:key,readingUnitTitle:null,projectId:null});}
export async function qualify(f:Fixture,key:string,candidate:AiCandidate){const payload=decoded(candidate);for(const[index,reference]of candidatePayloadCitationReferences(payload).entries())await f.service.recordCandidateCitationAssessment(f.store.clone(),key,{candidateId:candidate.id,candidateRevision:candidate.currentRevision,statementId:reference.statementId,evidenceItemId:requireFixtureValue(candidate.evidenceBundle.items[0]).id,expectedAssessmentRevision:0n,semanticRelation:'supports',rationale:'Synthetic checked source.',idempotencyKey:'qualify-'+candidate.currentRevision+'-'+index});await withDb(f.store,db=>db.run("insert into ai_evidence_inspections(id,candidate_id,candidate_revision,evidence_item_id,viewed_at) values(?1,?2,?3,?4,'now')",[randomUUID(),candidate.id,candidate.currentRevision,requireFixtureValue(candidate.evidenceBundle.items[0]).id]));return withDb(f.store,db=>new ReviewFacts(db).candidate(candidate.id));}
export const counts=(f:Fixture)=>withDb(f.store,db=>rowValues(db,'select (select count(*) from reference_records),(select count(*) from reference_record_revisions),(select count(*) from ai_review_decisions)'));
export const decide=(f:Fixture,key:string,request:AiReviewDecisionDraft)=>f.service.decideAnalysisCandidate(f.store.clone(),key,request);
