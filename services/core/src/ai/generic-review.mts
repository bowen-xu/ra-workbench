// Original core/ai/generic_review.rs. Domain decisions remain finite; Core retains atomic promotion and ledger.
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {SerdeResult} from '@research-assistant/workbench-backend-sdk/serde';
import type {CandidateValidationError} from '@research-assistant/workbench-backend-sdk/candidate-contracts';
import {candidateReviewObservation} from '@research-assistant/workbench-backend-sdk/candidate-review/contracts';
import type {ReviewInputV1, ReviewDecisionV1} from '@research-assistant/workbench-backend-sdk/candidate-review/wire';
import type {Connection} from '../storage/connection.mts';
import {OwnedTransaction, settleWith, confirmWith, BoundaryError, type Outcome} from '../hbs-storage/boundary.mts';
import type {CandidatePayload} from './candidate-contracts.mts';
import type {AiCandidate, AiReviewDecisionDraft} from './model.mts';
import {ReviewFacts, ReviewJournal, validateCitationReadiness} from './review-support.mts';
import {Flow} from './structured-resource-validation/flow.mts';
import {GenerationStorageUnknown} from './generation-storage-failure.mts';
import {AiError} from './error.mts';
export interface ReviewPlan {readonly draft: AiReviewDecisionDraft; readonly candidate: AiCandidate; readonly payload: CandidatePayload; readonly provenance: string | null; readonly paperId: string; readonly anchorIds: readonly string[]}
export type ReviewPromotion<P> = Promise<readonly [string, string, bigint] | null>;
export interface GenericReviewAdapter<P> {
  review(input: ReviewInputV1): ReviewDecisionV1;
  decode(candidate: AiCandidate, value: JsonValue): CandidatePayload;
  projectContainsPaper(db: Connection, project: string, paper: string): Promise<boolean>;
  promote(tx: Connection, plan: ReviewPlan): ReviewPromotion<P>;
}
function validated<P>(decision: ReviewDecisionV1): void {if (decision.kind !== 'validated') throw Flow.original<AiError, P>(new AiError('TemporaryUnavailable')); if (decision.rejection !== null) throw Flow.original<AiError, P>(AiError.fromCandidateValidation(decision.rejection));}
export function unwrapReviewResult<T, P>(result: SerdeResult<T, CandidateValidationError>): T {if ('Err' in result) throw Flow.original<AiError, P>(AiError.fromCandidateValidation(result.Err)); return result.Ok;}
export function reviewFlow<P>(cause: unknown): Flow<AiError, P> {return cause instanceof Flow ? cause : Flow.original(cause instanceof AiError ? cause : AiError.fromDatabase(cause instanceof Error ? cause : new Error(String(cause))));}
async function original<T, P>(operation: () => Promise<T>): Promise<T> {try {return await operation();} catch (cause) {throw reviewFlow<P>(cause);}}
export async function decideWith<P>(db: Connection, draft: AiReviewDecisionDraft, explicitSettlement: boolean, adapter: GenericReviewAdapter<P>): Promise<AiCandidate> {
  validated<P>(adapter.review({kind: 'validateDraft', draft: structuredClone(draft)}));
  const facts = new ReviewFacts(db), existing = await original(() => facts.genericDecision(draft.idempotencyKey));
  if (existing !== null) {validated<P>(adapter.review({kind: 'replay', draft: structuredClone(draft), existing})); return original(() => facts.candidate(draft.candidateId));}
  const candidate = await original(() => facts.candidate(draft.candidateId)); await original(() => facts.requireCompletedTurn(candidate.id));
  const decision = adapter.review({kind: 'candidate', draft: structuredClone(draft), observation: candidateReviewObservation(candidate, draft.candidateRevision)});
  if (decision.kind !== 'candidate') throw Flow.original<AiError, P>(new AiError('TemporaryUnavailable')); const semantics = unwrapReviewResult(decision.result);
  if (semantics.requiresInspection) validated<P>(adapter.review({kind: 'inspection', inspected: await original(() => facts.hasInspectedEvidence(draft.candidateId, draft.candidateRevision))}));
  const revision = candidate.revisions.find(revision => revision.revision === draft.candidateRevision); if (revision === undefined) throw Flow.original<AiError, P>(new AiError('InvalidInput', '找不到待审查的候选版本'));
  const payload = adapter.decode(candidate, structuredClone(revision.payload)); if (semantics.requiresCitations) {try {validateCitationReadiness(candidate, payload, null);} catch (cause) {throw reviewFlow<P>(cause);}}
  const evidence = candidate.evidenceBundle.items[0]; if (evidence === undefined) throw Flow.original<AiError, P>(new AiError('InvalidInput', '候选缺少可验证证据'));
  if (draft.projectId !== null) validated<P>(adapter.review({kind: 'projectMembership', contains: await adapter.projectContainsPaper(db, draft.projectId, evidence.paperId)}));
  const plan: ReviewPlan = {draft, candidate, payload, provenance: semantics.provenance, paperId: evidence.paperId, anchorIds: [...new Set(candidate.evidenceBundle.items.map(item => item.anchorId))]};
  await using tx = await original(() => OwnedTransaction.begin(db)); let result: Outcome<void, Flow<AiError, P>>;
  try {
    const target = plan.provenance !== null ? await adapter.promote(tx.connection, plan) : null, journal = new ReviewJournal(tx.connection);
    await original(() => journal.appendGeneric(draft, target === null ? null : {kind: target[0], id: target[1], revision: target[2]}));
    await original(() => journal.setReviewState(candidate.id, semantics.reviewState)); result = {ok: true, value: undefined};
  } catch (cause) {result = {ok: false, error: reviewFlow<P>(cause)};}
  const settled = await settleWith(tx, result, 'write', explicitSettlement, true, cause => cause instanceof AiError ? cause : AiError.fromDatabase(cause instanceof Error ? cause : new Error(String(cause))), () => new AiError('TemporaryUnavailable'));
  return confirmReview(db, settled, candidate, explicitSettlement);
}
type ReviewSettlement<P> = Awaited<ReturnType<typeof settleWith<P, void, AiError>>>;
export async function confirmReview<P>(db: Connection, settled: ReviewSettlement<P>, candidate: AiCandidate, explicitSettlement: boolean): Promise<AiCandidate> {
  try {confirmWith(db, settled, explicitSettlement, () => new AiError('TemporaryUnavailable'));}
  catch (cause) {
    if (cause instanceof BoundaryError) {
      if (cause.kind === 'pause') throw Flow.need<AiError, P>(cause.pause.need());
      if (explicitSettlement && cause.failure.needsRecovery()) throw Flow.original<AiError, P>(new AiError('GenerationStorageUnknown', GenerationStorageUnknown.fromFailure(candidate.runId, 'candidate_review', candidate.id, cause.failure)));
      throw Flow.fail<AiError, P>(cause.failure.failure);
    }
    throw cause;
  }
  return original(() => new ReviewFacts(db).candidate(candidate.id));
}
