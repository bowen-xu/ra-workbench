// Original core/ai/paper_item_review.rs. Paper-concept item qualification and acceptance retain their atomic boundary.
import type {PaperReviewInputV1, PaperReviewDecisionV1} from '@research-assistant/workbench-backend-sdk/candidate-review/paper';
import {paperItemCitationIds} from '@research-assistant/workbench-backend-sdk/candidate-review/paper';
import type {AiSuggestionItemDecisionDraft} from '@research-assistant/workbench-backend-sdk/candidate-review/items';
import {CandidatePayloadSerde} from '@research-assistant/workbench-backend-sdk/candidate-contracts/payloads';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {Connection} from '../storage/connection.mts';
import {OwnedTransaction, settleWith, type Outcome} from '../hbs-storage/boundary.mts';
import type {ItemReviewAdapter} from './item-review.mts';
import type {AiCandidate} from './model.mts';
import {ReviewFacts, ReviewJournal, currentPayloadSource, validateCitationReadiness} from './review-support.mts';
import {confirmReview, reviewFlow, unwrapReviewResult} from './generic-review.mts';
import {AiError} from './error.mts';
import {Flow} from './structured-resource-validation/flow.mts';
import {parseJson} from './sql-values.mts';
export interface PaperReviewAdapter<P> extends ItemReviewAdapter<P> {paper(input: PaperReviewInputV1): PaperReviewDecisionV1}
function checked<P>(decision: PaperReviewDecisionV1): void {if (decision.kind !== 'checked') throw Flow.original<AiError, P>(new AiError('TemporaryUnavailable')); if (decision.rejection !== null) throw Flow.original<AiError, P>(AiError.fromCandidateValidation(decision.rejection));}
async function original<T, P>(operation: () => Promise<T>): Promise<T> {try {return await operation();} catch (cause) {throw reviewFlow<P>(cause);}}
export async function decideWith<P>(db: Connection, draft: AiSuggestionItemDecisionDraft, explicitSettlement: boolean, adapter: PaperReviewAdapter<P>): Promise<AiCandidate> {
  const drafted = adapter.paper({kind: 'draft', draft: structuredClone(draft)}); if (drafted.kind !== 'draft') throw Flow.original<AiError, P>(new AiError('TemporaryUnavailable')); const hash = unwrapReviewResult(drafted.result);
  const facts = new ReviewFacts(db), existing = await original(() => facts.itemDecision(draft.idempotencyKey));
  if (existing !== null) {checked<P>(adapter.paper({kind: 'replay', draft: structuredClone(draft), requestHash: hash, existing})); return original(() => facts.candidate(draft.candidateId));}
  const candidate = await original(() => facts.candidate(draft.candidateId)); await original(() => facts.requireCompletedTurn(candidate.id));
  checked<P>(adapter.paper({kind: 'candidate', revision: draft.candidateRevision, currentRevision: candidate.currentRevision, reviewState: candidate.reviewState}));
  let source: JsonValue; try {source = currentPayloadSource(candidate)[0];} catch (cause) {throw reviewFlow<P>(cause);} const payload = adapter.decode(candidate, source);
  const revision = candidate.revisions.find(revision => revision.revision === candidate.currentRevision); if (revision === undefined) throw Flow.original<AiError, P>(new AiError('InvalidInput', '找不到候选当前版本')); const editor = revision.editorKind;
  let value: JsonValue; try {value = parseJson(new TextDecoder().decode(CandidatePayloadSerde.encode(payload)));} catch {throw Flow.original<AiError, P>(new AiError('TemporaryUnavailable'));}
  const selection = adapter.paper({kind: 'select', payload: value, suggestionId: draft.suggestionId}); if (selection.kind !== 'selected') throw Flow.original<AiError, P>(new AiError('TemporaryUnavailable')); const item = unwrapReviewResult(selection.result);
  const action = adapter.paper({kind: 'action', draft: structuredClone(draft), editorKind: editor, item: structuredClone(item)}); if (action.kind !== 'action') throw Flow.original<AiError, P>(new AiError('TemporaryUnavailable')); const semantics = unwrapReviewResult(action.result);
  if (semantics.isAccept) for (const id of paperItemCitationIds(item)) {try {validateCitationReadiness(candidate, payload, id);} catch (cause) {throw reviewFlow<P>(cause);}}
  const evidenceDecision = adapter.paper({kind: 'evidence', item: structuredClone(item)}); if (evidenceDecision.kind !== 'evidence') throw Flow.original<AiError, P>(new AiError('TemporaryUnavailable')); const evidenceIds = evidenceDecision.evidenceIds;
  if (draft.action === 'accept_unchanged') {const inspected = await original(() => facts.inspectedKeys(draft)); checked<P>(adapter.paper({kind: 'inspection', inspected: evidenceIds.some(key => inspected.has(key))}));}
  const paperDecision = adapter.paper({kind: 'paper', paperIds: candidate.evidenceBundle.items.map(evidence => evidence.paperId)}); if (paperDecision.kind !== 'paper') throw Flow.original<AiError, P>(new AiError('TemporaryUnavailable')); const paperId = unwrapReviewResult(paperDecision.result);
  await using tx = await original(() => OwnedTransaction.begin(db)); let result: Outcome<void, Flow<AiError, P>>;
  try {
    let target: readonly [string, string, bigint] | null = null;
    if (semantics.isAccept) {
      if (item.kind === 'relation' && draft.resolution?.kind === 'assert_relation') {
        const accepted = [...await original(() => new ReviewFacts(tx.connection).acceptedConceptTargets(candidate))].sort(([a], [b]) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
        if (!('PaperConceptMap' in payload)) throw Flow.original<AiError, P>(new AiError('InvalidInput', '候选不是论文概念图'));
        checked<P>(adapter.paper({kind: 'endpoints', conceptIds: payload.PaperConceptMap.concepts.map(concept => concept.id), relation: structuredClone(item), subjectId: draft.resolution.subjectConceptId, objectId: draft.resolution.objectConceptId, accepted}));
      }
      const promotion = adapter.paper({kind: 'promotion', item, paperId, candidateId: candidate.id, candidateRevision: draft.candidateRevision, resolution: structuredClone(draft.resolution), sources: candidate.evidenceBundle.items.map(evidence => [evidence.citationKey, evidence.anchorId])});
      if (promotion.kind !== 'promotion') throw Flow.original<AiError, P>(new AiError('TemporaryUnavailable')); target = await adapter.promote(tx.connection, unwrapReviewResult(promotion.result), semantics.provenance);
    }
    const journal = new ReviewJournal(tx.connection); await original(() => journal.appendItem(draft, hash, semantics.resolutionKind, target === null ? null : {kind: target[0], id: target[1], revision: target[2]}));
    const [terminal, accepted] = await original(() => journal.facts().itemCounts(candidate.id, candidate.currentRevision)); if (!('PaperConceptMap' in payload)) throw Flow.original<AiError, P>(new AiError('TemporaryUnavailable'));
    const total = BigInt(payload.PaperConceptMap.concepts.length + payload.PaperConceptMap.relations.length); if (total > 9_223_372_036_854_775_807n) throw Flow.original<AiError, P>(new AiError('TemporaryUnavailable'));
    const state = adapter.paper({kind: 'state', total, terminal, accepted, editorKind: editor, action: draft.action}); if (state.kind !== 'state') throw Flow.original<AiError, P>(new AiError('TemporaryUnavailable'));
    await original(() => journal.setReviewState(candidate.id, state.state)); result = {ok: true, value: undefined};
  } catch (cause) {result = {ok: false, error: reviewFlow<P>(cause)};}
  const settled = await settleWith(tx, result, 'write', explicitSettlement, true, cause => cause instanceof AiError ? cause : AiError.fromDatabase(cause instanceof Error ? cause : new Error(String(cause))), () => new AiError('TemporaryUnavailable'));
  return confirmReview(db, settled, candidate, explicitSettlement);
}
