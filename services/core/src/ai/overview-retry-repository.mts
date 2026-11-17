// Original core/ai/overview_retry_repository.rs.
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import type {Connection} from '../storage/connection.mts';
import type {GenerationPolicySource} from './generation-policy.mts';
import type {AiCandidate, AiEvidenceBundle, AiEvidencePreview, AiOverviewRetryContext, AiScopeItem, AiTaskSpecDraft} from './model.mts';
import type {PaperOverviewPayload, CandidatePayload} from './candidate-schema.mts';
import {decodeCandidateValue} from './candidate-schema.mts';
import {getCandidate} from './candidate-repository.mts';
import {previewFrozenOverviewEvidence} from './overview-evidence-repository.mts';
import {identity} from './paper-portrait.mts';
import {AiError} from './error.mts';
import {text, integer, type SqlRow} from './sql-values.mts';
const strings = defineSerde<readonly string[]>({kind: 'array', item: {kind: 'string'}});
export function validateRetryShape(draft: AiTaskSpecDraft): void {
  const candidate = draft.baseCandidateId !== null, revision = draft.baseCandidateRevision !== null, fields = draft.overviewFields.length > 0;
  if (candidate !== revision || candidate !== fields) throw new AiError('InvalidInput', '概要字段重试必须同时指定候选、基础版本和目标字段'); if (!candidate) return;
  if (draft.taskKind !== 'paper_overview') throw new AiError('InvalidInput', '只有论文概要任务支持字段级重试');
  if (draft.overviewProfileSelectionRevision !== null) throw new AiError('InvalidInput', '概要字段重试继承原候选画像，不能另行指定版本');
  const seen = new Set<string>(); if (draft.overviewFields.some(field => {if (!identity(field) || seen.has(field)) return true; seen.add(field); return false;})) throw new AiError('InvalidInput', '概要字段重试包含未知或重复字段');
}
export async function validateRetryCandidate(policy: GenerationPolicySource, connection: Connection, draft: AiTaskSpecDraft, scopeItem: AiScopeItem): Promise<readonly [AiOverviewRetryContext, AiEvidenceBundle] | null> {
  if (draft.baseCandidateId === null) return null; const baseRevision = draft.baseCandidateRevision; if (baseRevision === null) throw new AiError('InvalidInput', '概要字段重试缺少基础版本');
  const candidate = await getCandidate(connection, draft.baseCandidateId); validateRetryBase(candidate, baseRevision, scopeItem); validateRetryTargetsUnconfirmed(candidate, draft.overviewFields);
  const payload = currentOverviewPayload(policy, candidate);
  for (const target of draft.overviewFields) {const field = payload.fields.find(field => field.field === target); if (field === undefined) throw new AiError('InvalidInput', '概要候选缺少目标字段'); if (field.status === 'filled') throw new AiError('InvalidInput', '只能重试部分完成或未找到来源的概要字段');}
  return [{candidateId: candidate.id, baseRevision, targetFields: payload.fields.filter(field => draft.overviewFields.includes(field.field)).map(field => field.field)}, candidate.evidenceBundle];
}
export function retryEvidencePreview(bundle: AiEvidenceBundle): AiEvidencePreview[] {return previewFrozenOverviewEvidence(bundle);}
export async function insertRetryContext(tx: Connection, runId: string, context: AiOverviewRetryContext): Promise<void> {
  let raw: string; try {raw = new TextDecoder().decode(strings.encode(context.targetFields));} catch {throw new AiError('InvalidInput', '无法规范化概要重试字段');}
  await tx.run(`insert into ai_overview_retry_runs
         (run_id, candidate_id, base_revision, target_fields_json, created_at)
         values (?1, ?2, ?3, ?4, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`, [runId, context.candidateId, context.baseRevision, raw]);
}
export async function loadRetryContext(connection: Connection, runId: string): Promise<AiOverviewRetryContext | null> {
  const row = await connection.get(`select candidate_id, base_revision, target_fields_json
             from ai_overview_retry_runs where run_id = ?1`, [runId]) as SqlRow | undefined; if (row === undefined) return null;
  let targetFields: readonly string[]; try {targetFields = strings.decode(new TextEncoder().encode(text(row, 'target_fields_json')));} catch {throw new AiError('InvalidInput', '概要重试记录已损坏');}
  validateStoredFields(targetFields); return {candidateId: text(row, 'candidate_id'), baseRevision: integer(row, 'base_revision'), targetFields};
}
function validateRetryBase(candidate: AiCandidate, baseRevision: bigint, scopeItem: AiScopeItem): void {
  const matches = candidate.evidenceBundle.items.every(item => item.attachmentId === scopeItem.objectId && scopeItem.contentSha256 === item.contentSha256);
  if (candidate.candidateKind !== 'paper_overview_unit_v1' || candidate.currentRevision !== baseRevision || isTerminal(candidate.reviewState) || !matches) throw new AiError('InvalidInput', '概要候选、版本或 PDF 范围已变化，请重新选择字段');
}
function validateRetryTargetsUnconfirmed(candidate: AiCandidate, targetFields: readonly string[]): void {
  if (candidate.overviewFieldConfirmations.some(confirmation => confirmation.active && targetFields.includes(confirmation.fieldKind))) throw new AiError('InvalidInput', '已确认的概要字段不能再次由 AI 重试覆盖；请先撤销确认');
}
function currentOverviewPayload(policy: GenerationPolicySource, candidate: AiCandidate): PaperOverviewPayload {
  const revision = candidate.revisions.find(revision => revision.revision === candidate.currentRevision); if (revision === undefined) throw new AiError('InvalidInput', '概要候选缺少当前版本');
  return overviewPayload(decodeCandidateValue(policy, structuredClone(revision.payload), evidenceKeys(candidate.evidenceBundle)));
}
function overviewPayload(payload: CandidatePayload): PaperOverviewPayload {if ('PaperOverview' in payload) return payload.PaperOverview; throw new AiError('InvalidInput', '字段级重试只能用于论文概要候选');}
function validateStoredFields(fields: readonly string[]): void {const seen = new Set<string>(); if (fields.length === 0 || fields.some(field => {if (!identity(field) || seen.has(field)) return true; seen.add(field); return false;})) throw new AiError('InvalidInput', '概要重试字段记录无效');}
function evidenceKeys(bundle: AiEvidenceBundle): Set<string> {return new Set(bundle.items.map(item => item.citationKey));}
function isTerminal(state: string): boolean {return ['accepted_unchanged', 'accepted_after_edit', 'rejected'].includes(state);}
