// Retained read projection for active candidate reads until step 6.5c retires legacy generators.
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {Connection} from '../storage/connection.mts';
import type {AiCandidate, AiCandidateRevision, AiReviewDecision} from './model.mts';
import {listAttentionFeedback} from './attention-feedback-repository.mts';
import {listSummaryVersions} from './candidate-summary-repository.mts';
import {listCitationAssessments} from './citation-assessment-repository.mts';
import {loadBundle} from './evidence-repository.mts';
import {listOverviewFieldConfirmations} from './overview-confirmation-repository.mts';
import {listSuggestionItemDecisions} from './suggestion-review-repository.mts';
import {AiError} from './error.mts';
import {text, optionalText, integer, optionalInteger, parseJson, type SqlRow} from './sql-values.mts';
export * from './candidate-repository/generated.mts';
function isTerminal(state: string): boolean {return ['accepted_unchanged', 'accepted_after_edit', 'rejected'].includes(state);}
export async function getCandidate(connection: Connection, candidateId: string): Promise<AiCandidate> {
  const row = await connection.get(`select c.id, c.run_id, r.provider_id, r.model_id, c.candidate_kind,
                    c.schema_version, c.current_revision, c.review_state,
                    c.validation_status, c.original_payload_hash, c.created_at,
                    c.updated_at, c.evidence_bundle_id
             from ai_candidates c join ai_runs r on r.id = c.run_id where c.id = ?1`, [candidateId]) as SqlRow | undefined;
  if (row === undefined) throw new AiError('InvalidInput', '找不到 AI 候选');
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
