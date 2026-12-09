// Retained read projection for active candidate reads until step 6.5c retires legacy generators.
import type {Connection} from '../storage/connection.mts';
import type {AiAttentionFeedback} from './model.mts';
import {text, integer, type SqlRow} from './sql-values.mts';
export async function listAttentionFeedback(connection: Connection, candidateId: string): Promise<AiAttentionFeedback[]> {
  return (await connection.all(`select id, candidate_id, candidate_revision, suggestion_id, feedback_kind,
                note, idempotency_key, created_at
         from ai_attention_feedback where candidate_id = ?1 order by rowid`, [candidateId]) as SqlRow[]).map(row => ({
    id: text(row, 'id'), candidateId: text(row, 'candidate_id'), candidateRevision: integer(row, 'candidate_revision'),
    suggestionId: text(row, 'suggestion_id'), feedbackKind: text(row, 'feedback_kind'), note: text(row, 'note'),
    idempotencyKey: text(row, 'idempotency_key'), createdAt: text(row, 'created_at'),
  }));
}
