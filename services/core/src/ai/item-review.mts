// Original core/ai/item_review.rs. Per-item finite decisions retain original reads, checks and one transaction.
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {CandidatePayloadSerde} from '@research-assistant/workbench-backend-sdk/candidate-contracts/payloads';
import {suggestionEvidenceIds, type ItemReviewInputV1, type ItemReviewDecisionV1, type AiSuggestionItemDecisionDraft} from '@research-assistant/workbench-backend-sdk/candidate-review/items';
import type {KnowledgePromotionV1} from '@research-assistant/workbench-backend-sdk/knowledge-promotion';
import type {Connection} from '../storage/connection.mts';
import {OwnedTransaction, settleWith, type Outcome} from '../hbs-storage/boundary.mts';
import type {CandidatePayload} from './candidate-contracts.mts';
import type {AiCandidate} from './model.mts';
import {ReviewFacts, ReviewJournal, currentPayloadSource, validateCitationReadiness} from './review-support.mts';
import {confirmReview, reviewFlow, unwrapReviewResult} from './generic-review.mts';
import {AiError} from './error.mts';
import {Flow} from './structured-resource-validation/flow.mts';
import {parseJson, field} from './sql-values.mts';
export interface ItemReviewAdapter<P> {
  item(input: ItemReviewInputV1): ItemReviewDecisionV1;
  decode(candidate: AiCandidate, value: JsonValue): CandidatePayload;
  promote(tx: Connection, plan: KnowledgePromotionV1, provenance: string): Promise<readonly [string, string, bigint]>;
}
function checked<P>(decision: ItemReviewDecisionV1): void {if (decision.kind !== 'checked') throw Flow.original<AiError, P>(new AiError('TemporaryUnavailable')); if (decision.rejection !== null) throw Flow.original<AiError, P>(AiError.fromCandidateValidation(decision.rejection));}
async function original<T, P>(operation: () => Promise<T>): Promise<T> {try {return await operation();} catch (cause) {throw reviewFlow<P>(cause);}}
export async function decideWith<P>(db: Connection, draft: AiSuggestionItemDecisionDraft, explicitSettlement: boolean, adapter: ItemReviewAdapter<P>): Promise<AiCandidate> {
  const draftDecision = adapter.item({kind: 'draft', draft: structuredClone(draft)}); if (draftDecision.kind !== 'draft') throw Flow.original<AiError, P>(new AiError('TemporaryUnavailable')); const hash = unwrapReviewResult(draftDecision.result);
  const facts = new ReviewFacts(db), existing = await original(() => facts.itemDecision(draft.idempotencyKey));
  if (existing !== null) {checked<P>(adapter.item({kind: 'replay', draft: structuredClone(draft), requestHash: hash, existing})); return original(() => facts.candidate(draft.candidateId));}
  const candidate = await original(() => facts.candidate(draft.candidateId)); await original(() => facts.requireCompletedTurn(candidate.id));
  checked<P>(adapter.item({kind: 'candidate', revision: draft.candidateRevision, currentRevision: candidate.currentRevision, reviewState: candidate.reviewState}));
  checked<P>(adapter.item({kind: 'terminal', hasTerminalDecision: await original(() => facts.itemIsTerminal(draft))}));
  let source: JsonValue; try {source = currentPayloadSource(candidate)[0];} catch (cause) {throw reviewFlow<P>(cause);}
  const payload = adapter.decode(candidate, source), current = candidate.revisions.find(revision => revision.revision === candidate.currentRevision);
  if (current === undefined) throw Flow.original<AiError, P>(new AiError('InvalidInput', '找不到候选当前版本')); const editor = current.editorKind;
  let value: JsonValue; try {value = parseJson(new TextDecoder().decode(CandidatePayloadSerde.encode(payload)));} catch {throw Flow.original<AiError, P>(new AiError('TemporaryUnavailable'));}
  const selectDecision = adapter.item({kind: 'select', payload: structuredClone(value), suggestionId: draft.suggestionId}); if (selectDecision.kind !== 'selected') throw Flow.original<AiError, P>(new AiError('TemporaryUnavailable')); const selected = unwrapReviewResult(selectDecision.result);
  const actionDecision = adapter.item({kind: 'action', draft: structuredClone(draft), editorKind: editor, suggestion: structuredClone(selected)}); if (actionDecision.kind !== 'action') throw Flow.original<AiError, P>(new AiError('TemporaryUnavailable')); const semantics = unwrapReviewResult(actionDecision.result);
  if (semantics.isAccept) {try {validateCitationReadiness(candidate, payload, draft.suggestionId);} catch (cause) {throw reviewFlow<P>(cause);}}
  if (draft.action === 'accept_unchanged') {const inspected = await original(() => facts.inspectedKeys(draft)); checked<P>(adapter.item({kind: 'inspection', inspected: suggestionEvidenceIds(selected).some(id => inspected.has(id))}));}
  const anchorDecision = adapter.item({kind: 'anchors', evidenceIds: [...suggestionEvidenceIds(selected)], sources: candidate.evidenceBundle.items.map(item => [item.citationKey, item.anchorId])}); if (anchorDecision.kind !== 'anchors') throw Flow.original<AiError, P>(new AiError('TemporaryUnavailable')); const anchors = unwrapReviewResult(anchorDecision.result);
  await using tx = await original(() => OwnedTransaction.begin(db)); let result: Outcome<void, Flow<AiError, P>>;
  try {
    let target: readonly [string, string, bigint] | null = null;
    if (semantics.isAccept) {const promotion = adapter.item({kind: 'promotion', suggestion: selected, resolution: structuredClone(draft.resolution), anchorIds: anchors}); if (promotion.kind !== 'promotion') throw Flow.original<AiError, P>(new AiError('TemporaryUnavailable')); target = await adapter.promote(tx.connection, unwrapReviewResult(promotion.result), semantics.provenance);}
    const journal = new ReviewJournal(tx.connection); await original(() => journal.appendItem(draft, hash, semantics.resolutionKind, target === null ? null : {kind: target[0], id: target[1], revision: target[2]}));
    const [terminal, accepted] = await original(() => journal.facts().itemCounts(candidate.id, candidate.currentRevision)), suggestions = field(value, 'suggestions');
    const state = adapter.item({kind: 'state', total: BigInt(Array.isArray(suggestions) ? suggestions.length : 0), terminal, accepted, editorKind: editor, action: draft.action}); if (state.kind !== 'state') throw Flow.original<AiError, P>(new AiError('TemporaryUnavailable'));
    await original(() => journal.setReviewState(candidate.id, state.state)); result = {ok: true, value: undefined};
  } catch (cause) {result = {ok: false, error: reviewFlow<P>(cause)};}
  const settled = await settleWith(tx, result, 'write', explicitSettlement, true, cause => cause instanceof AiError ? cause : AiError.fromDatabase(cause instanceof Error ? cause : new Error(String(cause))), () => new AiError('TemporaryUnavailable'));
  return confirmReview(db, settled, candidate, explicitSettlement);
}
