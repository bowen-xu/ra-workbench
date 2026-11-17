// Original core/ai/candidate_summary_repository.rs. Versioned local summaries never rewrite candidate evidence or history.
import {randomUUID} from 'node:crypto';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {Connection} from '../storage/connection.mts';
import type {AiCandidate, AiCandidateSummaryDiscardDraft, AiCandidateSummarySelectionDraft, AiCandidateSummaryVersion, AiCandidateSummaryVersionDraft} from './model.mts';
import {getCandidate} from './candidate-repository.mts';
import {AiError} from './error.mts';
import {text, integer, optionalText, field, requiredRow, transaction, type SqlRow} from './sql-values.mts';
const SUMMARY_LIMIT = 1200;
export async function listSummaryVersions(connection: Connection, candidateId: string): Promise<AiCandidateSummaryVersion[]> {
  return (await connection.all(`select id, candidate_id, candidate_revision, version, summary_text,
                source_kind, is_selected, created_at, discarded_at
         from ai_candidate_summary_versions
         where candidate_id = ?1
         order by candidate_revision, version`, [candidateId]) as SqlRow[]).map(row => ({id: text(row, 'id'), candidateId: text(row, 'candidate_id'), candidateRevision: integer(row, 'candidate_revision'), version: integer(row, 'version'), summary: text(row, 'summary_text'), sourceKind: text(row, 'source_kind'), isSelected: integer(row, 'is_selected') === 1n, createdAt: text(row, 'created_at'), discardedAt: optionalText(row, 'discarded_at')}));
}
export async function createSummaryVersion(connection: Connection, draft: AiCandidateSummaryVersionDraft): Promise<AiCandidate> {
  validateIdempotencyKey(draft.idempotencyKey); const candidate = await getCandidate(connection, draft.candidateId); validateSummaryTarget(candidate, draft.candidateRevision);
  const existing = await connection.get(`select id from ai_candidate_summary_versions
             where candidate_id = ?1 and idempotency_key = ?2`, [draft.candidateId, draft.idempotencyKey]) as SqlRow | undefined;
  if (existing !== undefined) {await selectSummaryVersion(connection, {candidateId: draft.candidateId, candidateRevision: draft.candidateRevision, summaryVersionId: text(existing, 'id')}); return getCandidate(connection, candidate.id);}
  const revision = candidate.revisions.find(item => item.revision === draft.candidateRevision); if (revision === undefined) throw new AiError('InvalidInput', '找不到要摘要的候选版本');
  const summary = generateSelectionSummary(revision.payload), nextVersion = integer(await requiredRow(connection, `select coalesce(max(version), 0) + 1 as value
         from ai_candidate_summary_versions
         where candidate_id = ?1 and candidate_revision = ?2`, [draft.candidateId, draft.candidateRevision]), 'value');
  await transaction(connection, async tx => {
    await tx.run(`update ai_candidate_summary_versions
         set is_selected = 0
         where candidate_id = ?1 and candidate_revision = ?2 and discarded_at is null`, [draft.candidateId, draft.candidateRevision]);
    await tx.run(`insert into ai_candidate_summary_versions
         (id, candidate_id, candidate_revision, version, summary_text, source_kind,
          is_selected, idempotency_key, created_at)
         values (?1, ?2, ?3, ?4, ?5, 'local_extractive', 1, ?6,
                 strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`, [randomUUID(), draft.candidateId, draft.candidateRevision, nextVersion, summary, draft.idempotencyKey]);
  });
  return getCandidate(connection, candidate.id);
}
export async function selectSummaryVersion(connection: Connection, draft: AiCandidateSummarySelectionDraft): Promise<AiCandidate> {
  const candidate = await getCandidate(connection, draft.candidateId); validateSummaryTarget(candidate, draft.candidateRevision); await ensureAvailableSummary(connection, draft.candidateId, draft.candidateRevision, draft.summaryVersionId);
  await transaction(connection, async tx => {
    await tx.run(`update ai_candidate_summary_versions
         set is_selected = 0
         where candidate_id = ?1 and candidate_revision = ?2 and discarded_at is null`, [draft.candidateId, draft.candidateRevision]);
    await tx.run(`update ai_candidate_summary_versions
         set is_selected = 1
         where id = ?1`, [draft.summaryVersionId]);
  }); return getCandidate(connection, candidate.id);
}
export async function discardOtherSummaryVersions(connection: Connection, draft: AiCandidateSummaryDiscardDraft): Promise<AiCandidate> {
  const candidate = await getCandidate(connection, draft.candidateId); validateSummaryTarget(candidate, draft.candidateRevision); await ensureAvailableSummary(connection, draft.candidateId, draft.candidateRevision, draft.keepSummaryVersionId);
  await transaction(connection, async tx => {
    await tx.run(`update ai_candidate_summary_versions
         set discarded_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), is_selected = 0
         where candidate_id = ?1 and candidate_revision = ?2 and id <> ?3
               and discarded_at is null`, [draft.candidateId, draft.candidateRevision, draft.keepSummaryVersionId]);
    await tx.run(`update ai_candidate_summary_versions
         set is_selected = 1
         where id = ?1`, [draft.keepSummaryVersionId]);
  }); return getCandidate(connection, candidate.id);
}
function validateSummaryTarget(candidate: AiCandidate, revision: bigint): void {
  if (candidate.candidateKind !== 'selection_explanation_v1') throw new AiError('InvalidInput', '当前仅支持为 AI 选区解释生成摘要');
  if (candidate.currentRevision !== revision) throw new AiError('InvalidInput', '候选已产生新版本，请重新载入后再生成摘要');
  if (!candidate.revisions.some(item => item.revision === revision)) throw new AiError('InvalidInput', '找不到要摘要的候选版本');
}
async function ensureAvailableSummary(connection: Connection, candidateId: string, candidateRevision: bigint, summaryVersionId: string): Promise<void> {
  if (await connection.get(`select 1 from ai_candidate_summary_versions
             where id = ?1 and candidate_id = ?2 and candidate_revision = ?3
                   and discarded_at is null`, [summaryVersionId, candidateId, candidateRevision]) === undefined) throw new AiError('InvalidInput', '找不到可用的摘要版本');
}
function generateSelectionSummary(payload: JsonValue): string {
  if (field(payload, 'kind') !== 'selection_explanation_v1') throw new AiError('InvalidInput', '当前仅支持为 AI 选区解释生成摘要');
  const statements = field(payload, 'statements'); if (!Array.isArray(statements)) throw new AiError('InvalidInput', '候选缺少可摘要陈述');
  const parts = statements.map(statement => field(statement, 'text')).filter((value): value is string => typeof value === 'string').map(normalizeSpace).filter(value => value !== '').slice(0, 2);
  if (parts.length === 0) throw new AiError('InvalidInput', '候选缺少可摘要陈述'); if (statements.length > parts.length) parts.push(`共 ${statements.length} 条陈述`);
  let summary = parts.join('；'); const uncertainties = field(payload, 'uncertainties'), first = Array.isArray(uncertainties) ? uncertainties[0] : undefined;
  if (typeof first === 'string' && normalizeSpace(first) !== '') summary += `。不确定性：${normalizeSpace(first)}`; return truncateChars(summary, SUMMARY_LIMIT);
}
function normalizeSpace(value: string): string {return value.split(/\p{White_Space}+/u).filter(part => part !== '').join(' ');}
function truncateChars(value: string, limit: number): string {const chars = [...value]; return chars.length <= limit ? value : chars.slice(0, Math.max(limit - 1, 0)).join('') + '…';}
function validateIdempotencyKey(value: string): void {const length = [...value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '')].length; if (length < 1 || length > 200) throw new AiError('InvalidInput', '摘要生成请求标识无效');}
