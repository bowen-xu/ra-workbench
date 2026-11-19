// Original core/ai/candidate_repository.rs. Full revision history and current shared projections.
import {createHash, randomUUID} from 'node:crypto';
import {normalizeUuid} from '@research-assistant/agent-core/conversation';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {Connection} from '../storage/connection.mts';
import type {GenerationPolicySource, PreparedCandidate} from './generation-policy.mts';
import type {AiCandidate, AiCandidateRevision, AiCandidateRevisionDraft, AiReviewDecision} from './model.mts';
import {OwnedTransaction, settleWith, confirmWith, BoundaryError, type Outcome} from '../hbs-storage/boundary.mts';
import {readTurnOutcome} from '../agent/repository/projection.mts';
import {listAttentionFeedback} from './attention-feedback-repository.mts';
import {listSummaryVersions} from './candidate-summary-repository.mts';
import {listCitationAssessments} from './citation-assessment-repository.mts';
import {loadBundle} from './evidence-repository.mts';
import {listOverviewFieldConfirmations} from './overview-confirmation-repository.mts';
import {listSuggestionItemDecisions} from './suggestion-review-repository.mts';
import {AiError} from './error.mts';
import {Flow} from './structured-resource-validation/flow.mts';
import {GenerationStorageUnknown} from './generation-storage-failure.mts';
import {text, optionalText, integer, optionalInteger, boolean, parseJson, requiredRow, type SqlRow} from './sql-values.mts';
export * from './candidate-repository/generated.mts';
export async function ensureSharedTurnCompletedForCandidate(connection: Connection, candidateId: string): Promise<void> {
  const tableExists = async (name: string) => boolean(await requiredRow(connection, "select exists(select 1 from sqlite_master where type='table' and name=?1) as value", [name]), 'value');
  let mapping: SqlRow | undefined;
  if (await tableExists('agent_paper_analysis_submissions')) mapping = await connection.get(`select conversation_id, turn_id
                 from agent_paper_analysis_submissions where candidate_id = ?1 limit 1`, [candidateId]) as SqlRow | undefined;
  if (mapping === undefined && await tableExists('agent_legacy_ai_run_bindings') && await tableExists('agent_submissions')) mapping = await connection.get(`select binding.conversation_id, submission.turn_id
                 from agent_legacy_ai_run_bindings binding
                 join agent_submissions submission
                   on submission.conversation_id = binding.conversation_id
                  and submission.request_id = binding.request_id
                 where binding.candidate_id = ?1 limit 1`, [candidateId]) as SqlRow | undefined;
  if (mapping === undefined) return; let conversation: string, turn: string;
  try {conversation = normalizeUuid(text(mapping, 'conversation_id')); turn = normalizeUuid(text(mapping, 'turn_id'));} catch {throw new AiError('TemporaryUnavailable');}
  if (await readTurnOutcome(connection, conversation, turn) !== 'completed') throw new AiError('TemporaryUnavailable');
}
export function reviseCandidate(policy: GenerationPolicySource, connection: Connection, draft: AiCandidateRevisionDraft): Promise<AiCandidate> {
  return reviseCandidateWith(connection, draft, false, (db, candidate, value) => policy.revised(db, candidate.runId, candidate.id, candidate.candidateKind, candidate.evidenceBundle, value));
}
export async function reviseCandidateWith(connection: Connection, draft: AiCandidateRevisionDraft, explicitSettlement: boolean, prepare: (db: Connection, candidate: AiCandidate, value: JsonValue) => Promise<PreparedCandidate>): Promise<AiCandidate> {
  const trim = (value: string): string => value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');
  if ([...trim(draft.changeReason)].length > 500) throw new AiError('InvalidInput', '候选修订说明过长');
  const candidate = await getCandidate(connection, draft.candidateId);
  if (isTerminal(candidate.reviewState)) throw new AiError('InvalidInput', '已结束审查的候选不能再修改');
  if (candidate.suggestionItemDecisions.some(decision => ['accept_unchanged', 'accept_after_edit', 'reject'].includes(decision.action))) throw new AiError('InvalidInput', '候选已开始逐条终态审查，不能再改写整批建议');
  if (candidate.currentRevision !== draft.expectedRevision) throw new AiError('InvalidInput', '候选已产生新版本，请重新载入后再修改');
  const prepared = await prepare(connection, candidate, draft.payload), payloadJson = prepared.canonicalJson, payloadHash = hashText(payloadJson), nextRevision = candidate.currentRevision + 1n;
  await using tx = await OwnedTransaction.begin(connection); let result: Outcome<void, Flow<AiError, never>>;
  try {
    await tx.connection.run(`insert into ai_candidate_revisions
         (id, candidate_id, revision, payload_json, payload_hash, editor_kind,
          source_run_id, parent_revision, change_reason, created_at)
         values (?1, ?2, ?3, ?4, ?5, 'human', null, ?6, ?7,
                 strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`, [randomUUID(), candidate.id, nextRevision, payloadJson, payloadHash, candidate.currentRevision, trim(draft.changeReason)]);
    await tx.connection.run(`update ai_candidates set current_revision = ?2, review_state = 'edited',
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') where id = ?1`, [candidate.id, nextRevision]); result = {ok: true, value: undefined};
  } catch (cause) {result = {ok: false, error: Flow.original(asAi(cause))};}
  const settled = await settleWith(tx, result, 'write', explicitSettlement, true, asAi, () => new AiError('TemporaryUnavailable'));
  try {confirmWith(connection, settled, explicitSettlement, () => new AiError('TemporaryUnavailable'));}
  catch (cause) {if (BoundaryError.isStatic(cause, (value): value is AiError => value instanceof AiError)) {if (explicitSettlement && cause.kind === 'failure' && cause.failure.needsRecovery()) throw new AiError('GenerationStorageUnknown', GenerationStorageUnknown.fromFailure(candidate.runId, 'candidate_revision', candidate.id, cause.failure)); throw cause.intoStatic();} throw cause;}
  return getCandidate(connection, candidate.id);
}
function hashText(value: string): string {return createHash('sha256').update(value).digest('hex');}
function isTerminal(state: string): boolean {return ['accepted_unchanged', 'accepted_after_edit', 'rejected'].includes(state);}
function asAi(cause: unknown): AiError {return cause instanceof AiError ? cause : AiError.fromDatabase(cause instanceof Error ? cause : new Error(String(cause)));}
export async function listCandidates(connection: Connection, projectId: string | null, paperId: string | null): Promise<AiCandidate[]> {
  const rows = await connection.all(`select c.id
         from ai_candidates c
         join ai_evidence_items e on e.bundle_id = c.evidence_bundle_id and e.ordinal = 0
         where (?1 is null or exists(
             select 1 from project_items p where p.project_id = ?1 and p.item_id = e.paper_id
         ))
         and (?2 is null or (e.paper_id = ?2 and not exists(
             select 1 from ai_evidence_items other
             where other.bundle_id = c.evidence_bundle_id and other.paper_id != ?2
         )))
         order by c.updated_at desc, c.id desc`, [projectId, paperId]) as SqlRow[], candidates: AiCandidate[] = [];
  for (const row of rows) {try {candidates.push(await getCandidate(connection, text(row, 'id')));} catch (cause) {if (!(cause instanceof AiError) || cause.kind !== 'InvalidInput') throw cause;}} return candidates;
}
export async function getCandidate(connection: Connection, candidateId: string): Promise<AiCandidate> {
  const row = await connection.get(`select c.id, c.run_id, r.provider_id, r.model_id, c.candidate_kind,
                    c.schema_version, c.current_revision, c.review_state,
                    c.validation_status, c.original_payload_hash, c.created_at,
                    c.updated_at, c.evidence_bundle_id
             from ai_candidates c join ai_runs r on r.id = c.run_id where c.id = ?1`, [candidateId]) as SqlRow | undefined; if (row === undefined) throw new AiError('InvalidInput', '找不到 AI 候选');
  const currentRevision = integer(row, 'current_revision'), evidenceBundle = await loadBundle(connection, text(row, 'evidence_bundle_id'));
  const revisions = await listRevisions(connection, candidateId), decisions = await listDecisions(connection, candidateId), attentionFeedback = await listAttentionFeedback(connection, candidateId), suggestionItemDecisions = await listSuggestionItemDecisions(connection, candidateId), citationAssessments = await listCitationAssessments(connection, candidateId), inspectedEvidenceItemIds = await listInspectedEvidenceItemIds(connection, candidateId, currentRevision), overviewFieldConfirmations = await listOverviewFieldConfirmations(connection, candidateId), summaryVersions = await listSummaryVersions(connection, candidateId);
  let reviewState = text(row, 'review_state'); if (overviewFieldConfirmations.some(confirmation => confirmation.active) && !isTerminal(reviewState)) reviewState = 'partially_accepted';
  return {id: text(row, 'id'), runId: text(row, 'run_id'), providerId: text(row, 'provider_id'), modelId: text(row, 'model_id'), candidateKind: text(row, 'candidate_kind'), schemaVersion: integer(row, 'schema_version'), currentRevision, reviewState, validationStatus: text(row, 'validation_status'), originalPayloadHash: text(row, 'original_payload_hash'), createdAt: text(row, 'created_at'), updatedAt: text(row, 'updated_at'), evidenceBundle, revisions, decisions, attentionFeedback, suggestionItemDecisions, citationAssessments, inspectedEvidenceItemIds, overviewFieldConfirmations, summaryVersions};
}
async function listInspectedEvidenceItemIds(connection: Connection, candidateId: string, candidateRevision: bigint): Promise<string[]> {return (await connection.all(`select evidence_item_id from ai_evidence_inspections
         where candidate_id = ?1 and candidate_revision = ?2
         order by viewed_at, evidence_item_id`, [candidateId, candidateRevision]) as SqlRow[]).map(row => text(row, 'evidence_item_id'));}
async function listRevisions(connection: Connection, candidateId: string): Promise<AiCandidateRevision[]> {
  return (await connection.all(`select id, revision, payload_json, payload_hash, editor_kind, source_run_id,
                parent_revision, change_reason, created_at
         from ai_candidate_revisions where candidate_id = ?1 order by revision`, [candidateId]) as SqlRow[]).map(row => {
    let payload: JsonValue; try {payload = parseJson(text(row, 'payload_json'));} catch (cause) {throw AiError.fromDatabase(cause instanceof Error ? cause : new Error(String(cause)));}
    return {id: text(row, 'id'), revision: integer(row, 'revision'), payload, payloadHash: text(row, 'payload_hash'), editorKind: text(row, 'editor_kind'), sourceRunId: optionalText(row, 'source_run_id'), parentRevision: optionalInteger(row, 'parent_revision'), changeReason: text(row, 'change_reason'), createdAt: text(row, 'created_at')};
  });
}
async function listDecisions(connection: Connection, candidateId: string): Promise<AiReviewDecision[]> {return (await connection.all(`select id, candidate_id, candidate_revision, action, rationale, idempotency_key,
                target_object_kind, target_object_id, target_object_revision, created_at
         from ai_review_decisions where candidate_id = ?1 order by created_at, id`, [candidateId]) as SqlRow[]).map(row => ({id: text(row, 'id'), candidateId: text(row, 'candidate_id'), candidateRevision: integer(row, 'candidate_revision'), action: text(row, 'action'), rationale: text(row, 'rationale'), idempotencyKey: text(row, 'idempotency_key'), targetObjectKind: optionalText(row, 'target_object_kind'), targetObjectId: optionalText(row, 'target_object_id'), targetObjectRevision: optionalInteger(row, 'target_object_revision'), createdAt: text(row, 'created_at')}));}
