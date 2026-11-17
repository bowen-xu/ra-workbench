// Original core/ai/overview_confirmation_repository.rs. Core only reads and appends the shared ledger.
import type {Connection} from '../storage/connection.mts';
import type {AiOverviewConfirmationBatch, AiOverviewFieldConfirmation} from './model.mts';
import {AiError} from './error.mts';
import {text, optionalText, integer, boolean, requiredRow, type SqlRow} from './sql-values.mts';
const FIELD_SELECT = `select f.id, f.batch_id, f.candidate_id, f.candidate_revision,
                    f.field_kind, f.field_payload_hash, f.decision_kind,
                    f.target_reading_unit_id, f.target_applied_revision,
                    f.created_at, coalesce(u.created_at, r.created_at) as undone_at,
                    case when u.id is null then r.created_at else null end as review_reset_at
             from ai_overview_field_confirmations f
             left join ai_overview_confirmation_undos u on u.batch_id = f.batch_id
             left join ai_overview_field_review_resets r on r.field_confirmation_id = f.id`;
export async function listOverviewFieldConfirmations(connection: Connection, candidateId: string): Promise<AiOverviewFieldConfirmation[]> {return (await connection.all(`${FIELD_SELECT}
             where f.candidate_id = ?1 order by f.created_at, f.id`, [candidateId]) as SqlRow[]).map(confirmationFromRow);}
export async function loadConfirmationBatch(connection: Connection, batchId: string): Promise<AiOverviewConfirmationBatch> {
  const row = await connection.get(`select b.id, b.candidate_id, b.candidate_revision, b.scope_kind,
                    b.paper_id, b.project_id, b.idempotency_key, b.created_at,
                    u.created_at as undone_at
             from ai_overview_confirmation_batches b
             left join ai_overview_confirmation_undos u on u.batch_id = b.id
             where b.id = ?1`, [batchId]) as SqlRow | undefined;
  if (row === undefined) throw new AiError('InvalidInput', '找不到确认批次');
  const fieldConfirmations = (await connection.all(`${FIELD_SELECT}
             where f.batch_id = ?1 order by f.created_at, f.id`, [batchId]) as SqlRow[]).map(confirmationFromRow);
  return {id: text(row, 'id'), candidateId: text(row, 'candidate_id'), candidateRevision: integer(row, 'candidate_revision'), scopeKind: text(row, 'scope_kind'), paperId: text(row, 'paper_id'), projectId: optionalText(row, 'project_id'), idempotencyKey: text(row, 'idempotency_key'), createdAt: text(row, 'created_at'), active: fieldConfirmations.some(field => field.active), undoneAt: optionalText(row, 'undone_at'), fieldConfirmations};
}
function confirmationFromRow(row: SqlRow): AiOverviewFieldConfirmation {
  const undoneAt = optionalText(row, 'undone_at');
  return {id: text(row, 'id'), batchId: text(row, 'batch_id'), candidateId: text(row, 'candidate_id'), candidateRevision: integer(row, 'candidate_revision'), fieldKind: text(row, 'field_kind'), fieldPayloadHash: text(row, 'field_payload_hash'), decisionKind: text(row, 'decision_kind'), targetReadingUnitId: text(row, 'target_reading_unit_id'), targetAppliedRevision: integer(row, 'target_applied_revision'), createdAt: text(row, 'created_at'), active: undoneAt === null, undoneAt, reviewResetAt: optionalText(row, 'review_reset_at')};
}
async function optionalValue(db: Connection, sql: string, id: string, key: string): Promise<string | null> {const row = await db.get(sql, [id]) as SqlRow | undefined; return row === undefined ? null : optionalText(row, key);}
export function batchForKey(db: Connection, key: string): Promise<string | null> {return optionalValue(db, 'select id from ai_overview_confirmation_batches where idempotency_key = ?1', key, 'id');}
export async function storedReviewState(db: Connection, id: string): Promise<string> {return text(await requiredRow(db, 'select review_state from ai_candidates where id = ?1', [id]), 'review_state');}
export async function resetKeyExists(db: Connection, key: string): Promise<boolean> {return boolean(await requiredRow(db, 'select exists(select 1 from ai_overview_field_review_resets where idempotency_key=?1) as value', [key]), 'value');}
export function undoForKey(db: Connection, key: string): Promise<string | null> {return optionalValue(db, 'select batch_id from ai_overview_confirmation_undos where idempotency_key = ?1', key, 'batch_id');}
export function resetForKey(db: Connection, key: string): Promise<string | null> {return optionalValue(db, 'select field_confirmation_id from ai_overview_field_review_resets where idempotency_key = ?1', key, 'field_confirmation_id');}
export async function undoKeyExists(db: Connection, key: string): Promise<boolean> {return boolean(await requiredRow(db, 'select exists(select 1 from ai_overview_confirmation_undos where idempotency_key = ?1) as value', [key]), 'value');}
export async function isBatchActive(db: Connection, id: string): Promise<boolean> {return boolean(await requiredRow(db, 'select not exists(select 1 from ai_overview_confirmation_undos where batch_id = ?1) as value', [id]), 'value');}
export async function previousSnapshot(db: Connection, id: string): Promise<string | null> {return optionalText(await requiredRow(db, 'select previous_snapshot_json from ai_overview_field_confirmations where id = ?1', [id]), 'previous_snapshot_json');}
export async function previousState(db: Connection, id: string): Promise<string> {return text(await requiredRow(db, 'select previous_candidate_review_state from ai_overview_confirmation_batches where id = ?1', [id]), 'previous_candidate_review_state');}
export type ActiveCount = 'DistinctFields' | 'Confirmations';
export async function activeCount(db: Connection, id: string, mode: ActiveCount): Promise<bigint> {
  const sql = mode === 'DistinctFields' ? `select count(distinct f.field_kind) as value
         from ai_overview_field_confirmations f
         join ai_overview_confirmation_batches b on b.id = f.batch_id
         left join ai_overview_confirmation_undos u on u.batch_id = b.id
         left join ai_overview_field_review_resets r on r.field_confirmation_id = f.id
         where f.candidate_id = ?1 and u.id is null and r.id is null` : `select count(*) as value from ai_overview_field_confirmations f
         join ai_overview_confirmation_batches b on b.id = f.batch_id
         left join ai_overview_confirmation_undos u on u.batch_id = b.id
         left join ai_overview_field_review_resets r on r.field_confirmation_id = f.id
         where f.candidate_id = ?1 and u.id is null and r.id is null`;
  return integer(await requiredRow(db, sql, [id]), 'value');
}
export async function hasHuman(db: Connection, id: string): Promise<boolean> {return boolean(await requiredRow(db, `select exists(
                 select 1 from ai_overview_field_confirmations f
                 join ai_overview_confirmation_batches b on b.id = f.batch_id
                 left join ai_overview_confirmation_undos u on u.batch_id = b.id
                 left join ai_overview_field_review_resets r on r.field_confirmation_id = f.id
                 where f.candidate_id = ?1 and f.decision_kind = 'human_edited' and u.id is null and r.id is null
             ) as value`, [id]), 'value');}
export interface BatchInsert {readonly id: string; readonly candidate: string; readonly revision: bigint; readonly scope: string; readonly paper: string; readonly project: string | null; readonly previousState: string; readonly key: string}
export interface FieldInsert {readonly id: string; readonly batch: string; readonly candidate: string; readonly revision: bigint; readonly field: string; readonly hash: string; readonly decision: string; readonly target: string; readonly appliedRevision: bigint; readonly previousSnapshot: string | null}
export async function appendBatch(tx: Connection, row: BatchInsert): Promise<void> {await tx.run(`insert into ai_overview_confirmation_batches
         (id, candidate_id, candidate_revision, scope_kind, paper_id, project_id,
          previous_candidate_review_state, idempotency_key, created_at)
         values (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8,
                 strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`, [row.id, row.candidate, row.revision, row.scope, row.paper, row.project, row.previousState, row.key]);}
export async function appendField(tx: Connection, row: FieldInsert): Promise<void> {await tx.run(`insert into ai_overview_field_confirmations
             (id, batch_id, candidate_id, candidate_revision, field_kind,
              field_payload_hash, decision_kind, target_reading_unit_id,
              target_applied_revision, previous_snapshot_json, created_at)
             values (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10,
                     strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`, [row.id, row.batch, row.candidate, row.revision, row.field, row.hash, row.decision, row.target, row.appliedRevision, row.previousSnapshot]);}
export async function appendUndo(tx: Connection, id: string, batch: string, key: string): Promise<void> {await tx.run(`insert into ai_overview_confirmation_undos
         (id, batch_id, idempotency_key, created_at)
         values (?1, ?2, ?3, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`, [id, batch, key]);}
export async function appendReset(tx: Connection, id: string, field: string, key: string): Promise<void> {await tx.run("insert into ai_overview_field_review_resets (id, field_confirmation_id, idempotency_key, created_at) values (?1, ?2, ?3, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))", [id, field, key]);}
export async function setReviewState(tx: Connection, candidate: string, state: string): Promise<void> {await tx.run(`update ai_candidates set review_state = ?2,
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') where id = ?1`, [candidate, state]);}
