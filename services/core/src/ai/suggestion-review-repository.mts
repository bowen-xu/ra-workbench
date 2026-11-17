// Original core/ai/suggestion_review_repository.rs.
import type {Connection} from '../storage/connection.mts';
import type {AiSuggestionItemDecision} from './model.mts';
import {text, optionalText, integer, optionalInteger, type SqlRow} from './sql-values.mts';
export async function listSuggestionItemDecisions(connection: Connection, candidateId: string): Promise<AiSuggestionItemDecision[]> {
  return (await connection.all(`select id, candidate_id, candidate_revision, suggestion_id, action,
                resolution_kind, rationale, idempotency_key, target_object_kind,
                target_object_id, target_object_revision, created_at
         from ai_suggestion_item_decisions where candidate_id = ?1 order by created_at, id`, [candidateId]) as SqlRow[]).map(row => ({id: text(row, 'id'), candidateId: text(row, 'candidate_id'), candidateRevision: integer(row, 'candidate_revision'), suggestionId: text(row, 'suggestion_id'), action: text(row, 'action'), resolutionKind: text(row, 'resolution_kind'), rationale: text(row, 'rationale'), idempotencyKey: text(row, 'idempotency_key'), targetObjectKind: optionalText(row, 'target_object_kind'), targetObjectId: optionalText(row, 'target_object_id'), targetObjectRevision: optionalInteger(row, 'target_object_revision'), createdAt: text(row, 'created_at')}));
}
