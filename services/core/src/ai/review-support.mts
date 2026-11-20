import {loadMatrixSynthesisContext} from './matrix-synthesis-context-repository.mts';
import type {AiMatrixSynthesisContext} from './model.mts';
// Original core/ai/review_support.rs. Borrowed facts and journal expose neither a guard nor transaction settlement.
import {randomUUID} from 'node:crypto';
import type {Connection} from '../storage/connection.mts';
import type {AiCandidate, AiReviewDecisionDraft, AiSuggestionItemDecisionDraft} from './model.mts';
import {getCandidate, ensureSharedTurnCompletedForCandidate} from './candidate-repository.mts';
import {text, integer, boolean, requiredRow, type SqlRow} from './sql-values.mts';
export {reviseCandidateWith} from './candidate-repository.mts';
export {currentPayloadSource, recordCitationAssessmentWith, validateCitationReadiness} from './citation-assessment-repository.mts';
export {decideWith} from './generic-review.mts';
export type {GenericReviewAdapter, ReviewPlan, ReviewPromotion} from './generic-review.mts';
export type {AiCandidate, AiMatrixSynthesisContext, AiReviewDecisionDraft, AiSuggestionItemDecisionDraft, AiSuggestionResolutionDraft} from './model.mts';
export type GenericDecision = readonly [string, bigint, string, string];
export class ReviewFacts {
  constructor(private readonly db: Connection) {}
  matrixContext(run: string): Promise<AiMatrixSynthesisContext | null> {return loadMatrixSynthesisContext(this.db, run);}
  candidate(id: string): Promise<AiCandidate> {return getCandidate(this.db, id);}
  requireCompletedTurn(id: string): Promise<void> {return ensureSharedTurnCompletedForCandidate(this.db, id);}
  async genericDecision(key: string): Promise<GenericDecision | null> {
    const row = await this.db.get(`select candidate_id, candidate_revision, action, rationale
             from ai_review_decisions where idempotency_key = ?1`, [key]) as SqlRow | undefined;
    return row === undefined ? null : [text(row, 'candidate_id'), integer(row, 'candidate_revision'), text(row, 'action'), text(row, 'rationale')];
  }
  async itemDecision(key: string): Promise<readonly [string, string] | null> {
    const row = await this.db.get(`select candidate_id, request_hash from ai_suggestion_item_decisions
             where idempotency_key = ?1`, [key]) as SqlRow | undefined; return row === undefined ? null : [text(row, 'candidate_id'), text(row, 'request_hash')];
  }
  async itemIsTerminal(draft: AiSuggestionItemDecisionDraft): Promise<boolean> {return boolean(await requiredRow(this.db, `select exists(select 1 from ai_suggestion_item_decisions
         where candidate_id = ?1 and candidate_revision = ?2 and suggestion_id = ?3
           and action in ('accept_unchanged', 'accept_after_edit', 'reject')) as value`, [draft.candidateId, draft.candidateRevision, draft.suggestionId]), 'value');}
  async hasInspectedEvidence(id: string, revision: bigint): Promise<boolean> {return boolean(await requiredRow(this.db, `select exists(select 1 from ai_evidence_inspections
             where candidate_id = ?1 and candidate_revision = ?2) as value`, [id, revision]), 'value');}
  async inspectedKeys(draft: AiSuggestionItemDecisionDraft): Promise<Set<string>> {return new Set((await this.db.all(`select e.citation_key from ai_evidence_inspections i
         join ai_evidence_items e on e.id = i.evidence_item_id
         where i.candidate_id = ?1 and i.candidate_revision = ?2`, [draft.candidateId, draft.candidateRevision]) as SqlRow[]).map(row => text(row, 'citation_key')));}
  async itemCounts(id: string, revision: bigint): Promise<readonly [bigint, bigint]> {
    const row = await requiredRow(this.db, `select count(distinct case when action in
                    ('accept_unchanged', 'accept_after_edit', 'reject') then suggestion_id end) as terminal,
                count(distinct case when action in
                    ('accept_unchanged', 'accept_after_edit') then suggestion_id end) as accepted
         from ai_suggestion_item_decisions
         where candidate_id = ?1 and candidate_revision = ?2`, [id, revision]); return [integer(row, 'terminal'), integer(row, 'accepted')];
  }
  async acceptedConceptTargets(candidate: AiCandidate): Promise<Map<string, string>> {return new Map((await this.db.all(`select suggestion_id, target_object_id from ai_suggestion_item_decisions
         where candidate_id = ?1 and candidate_revision = ?2
           and action in ('accept_unchanged', 'accept_after_edit')
           and target_object_kind = 'concept'`, [candidate.id, candidate.currentRevision]) as SqlRow[]).map(row => [text(row, 'suggestion_id'), text(row, 'target_object_id')]));}
}
export interface ReviewTarget {readonly kind: string; readonly id: string; readonly revision: bigint}
export class ReviewJournal {
  constructor(private readonly tx: Connection) {}
  facts(): ReviewFacts {return new ReviewFacts(this.tx);}
  async appendGeneric(draft: AiReviewDecisionDraft, target: ReviewTarget | null): Promise<void> {
    await this.tx.run(`insert into ai_review_decisions
         (id, candidate_id, candidate_revision, action, rationale, idempotency_key,
          target_object_kind, target_object_id, target_object_revision, created_at)
         values (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9,
                 strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`, [randomUUID(), draft.candidateId, draft.candidateRevision, draft.action, draft.rationale.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, ''), draft.idempotencyKey, target?.kind ?? null, target?.id ?? null, target?.revision ?? null]);
  }
  async appendItem(draft: AiSuggestionItemDecisionDraft, requestHash: string, resolutionKind: string, target: ReviewTarget | null): Promise<void> {
    await this.tx.run(`insert into ai_suggestion_item_decisions
         (id, candidate_id, candidate_revision, suggestion_id, action, resolution_kind,
          rationale, idempotency_key, request_hash, target_object_kind, target_object_id,
          target_object_revision, created_at)
         values (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12,
                 strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`, [randomUUID(), draft.candidateId, draft.candidateRevision, draft.suggestionId, draft.action, resolutionKind, draft.rationale.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, ''), draft.idempotencyKey, requestHash, target?.kind ?? null, target?.id ?? null, target?.revision ?? null]);
  }
  async setReviewState(id: string, state: string): Promise<void> {await this.tx.run(`update ai_candidates set review_state = ?2,
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') where id = ?1`, [id, state]);}
}
