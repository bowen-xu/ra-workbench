// Retained read projection for active candidate reads until step 6.5c retires legacy generators.
import type {Connection} from '../storage/connection.mts';
import type {AiOverviewFieldConfirmation} from './model.mts';
import {text, optionalText, integer, type SqlRow} from './sql-values.mts';
export async function listOverviewFieldConfirmations(connection: Connection, candidateId: string): Promise<AiOverviewFieldConfirmation[]> {
  return (await connection.all(`select f.id, f.batch_id, f.candidate_id, f.candidate_revision,
                f.field_kind, f.field_payload_hash, f.decision_kind,
                f.target_reading_unit_id, f.target_applied_revision,
                f.created_at, coalesce(u.created_at, r.created_at) as undone_at,
                case when u.id is null then r.created_at else null end as review_reset_at
         from ai_overview_field_confirmations f
         left join ai_overview_confirmation_undos u on u.batch_id = f.batch_id
         left join ai_overview_field_review_resets r on r.field_confirmation_id = f.id
         where f.candidate_id = ?1 order by f.created_at, f.id`, [candidateId]) as SqlRow[]).map(row => {
    const undoneAt = optionalText(row, 'undone_at');
    return {
      id: text(row, 'id'), batchId: text(row, 'batch_id'), candidateId: text(row, 'candidate_id'),
      candidateRevision: integer(row, 'candidate_revision'), fieldKind: text(row, 'field_kind'),
      fieldPayloadHash: text(row, 'field_payload_hash'), decisionKind: text(row, 'decision_kind'),
      targetReadingUnitId: text(row, 'target_reading_unit_id'), targetAppliedRevision: integer(row, 'target_applied_revision'),
      createdAt: text(row, 'created_at'), active: undoneAt === null, undoneAt,
      reviewResetAt: optionalText(row, 'review_reset_at'),
    };
  });
}
