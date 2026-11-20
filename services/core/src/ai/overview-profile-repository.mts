// Original core/ai/overview_profile_repository.rs.
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import {AiReadingProfileRefSerde} from '@research-assistant/workbench-backend-sdk/candidate-contracts';
import type {Connection} from '../storage/connection.mts';
import type {GenerationPolicySource} from './generation-policy.mts';
import type {AiOverviewProfileContext, AiOverviewRetryContext, AiReadingProfileRef, AiScopeItem, AiTaskSpecDraft} from './model.mts';
import {OVERVIEW_FIELDS} from './candidate-schema.mts';
import {getCandidate} from './candidate-repository.mts';
import * as paperTemplate from './paper-template.mts';
import {AiError} from './error.mts';
import {text, integer, type SqlRow} from './sql-values.mts';
const references = defineSerde<readonly AiReadingProfileRef[]>({kind: 'array', item: {kind: 'ref', resolve: () => AiReadingProfileRefSerde.shape}});
const strings = defineSerde<readonly string[]>({kind: 'array', item: {kind: 'string'}});
const decode = <T,>(serde: {decode(bytes: Uint8Array): T}, value: string, message: string): T => {try {return serde.decode(new TextEncoder().encode(value));} catch {throw new AiError('InvalidInput', message);}};
const encode = <T,>(serde: {encode(value: T): Uint8Array}, value: T, message: string): string => {try {return new TextDecoder().decode(serde.encode(value));} catch {throw new AiError('InvalidInput', message);}};
export async function resolveOverviewProfile(policy: GenerationPolicySource, connection: Connection, draft: AiTaskSpecDraft, scopeItem: AiScopeItem, retry: AiOverviewRetryContext | null): Promise<AiOverviewProfileContext | null> {
  if (retry !== null) {const candidate = await getCandidate(connection, retry.candidateId); return loadOverviewProfile(connection, candidate.runId);}
  if (draft.paperTemplateRef !== null) {if (scopeItem.parentObjectId === null) throw new AiError('InvalidInput', '模板提取附件缺少所属文献'); return paperTemplate.resolve(policy, connection, scopeItem.parentObjectId, draft.paperTemplateRef);}
  if (draft.overviewProfileSelectionRevision === null) return null;
  if (scopeItem.parentObjectId === null) throw new AiError('InvalidInput', '概要附件缺少所属文献'); return resolveSelection(connection, scopeItem.parentObjectId, draft.overviewProfileSelectionRevision);
}
export async function resolveSelection(connection: Connection, paperId: string, selectionRevision: bigint): Promise<AiOverviewProfileContext> {
  const row = await connection.get(`select profile_refs_json from paper_reading_profile_selections
             where paper_id = ?1 and revision = ?2`, [paperId, selectionRevision]) as SqlRow | undefined;
  if (row === undefined) throw new AiError('InvalidInput', '阅读画像未确认或版本已变化，请重新预览');
  const profileRefs = decode(references, text(row, 'profile_refs_json'), '阅读画像选择记录已损坏'), fieldKinds = await resolveFields(connection, profileRefs);
  return {paperTemplate: null, paperId, selectionRevision, profileRefs, fieldKinds};
}
export async function insertOverviewProfile(tx: Connection, runId: string, context: AiOverviewProfileContext): Promise<void> {
  if (context.paperTemplate !== null) return paperTemplate.insertRun(tx, runId, context);
  await tx.run(`insert into ai_overview_profile_runs
         (run_id, paper_id, selection_revision, profile_refs_json, field_kinds_json, created_at)
         values (?1, ?2, ?3, ?4, ?5, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`, [runId, context.paperId, context.selectionRevision, encode(references, context.profileRefs, '无法保存 AI 阅读画像'), encode(strings, context.fieldKinds, '无法保存 AI 阅读画像字段')]);
}
export async function loadOverviewProfile(connection: Connection, runId: string): Promise<AiOverviewProfileContext | null> {
  const template = await paperTemplate.loadRun(connection, runId); if (template !== null) return template;
  const row = await connection.get(`select paper_id, selection_revision, profile_refs_json, field_kinds_json
             from ai_overview_profile_runs where run_id = ?1`, [runId]) as SqlRow | undefined; if (row === undefined) return null;
  const profileRefs = decode(references, text(row, 'profile_refs_json'), 'AI 阅读画像记录已损坏'), fieldKinds = decode(strings, text(row, 'field_kinds_json'), 'AI 阅读画像字段记录已损坏'); validateContext(profileRefs, fieldKinds);
  return {paperTemplate: null, paperId: text(row, 'paper_id'), selectionRevision: integer(row, 'selection_revision'), profileRefs, fieldKinds};
}
async function resolveFields(connection: Connection, profileRefs: readonly AiReadingProfileRef[]): Promise<string[]> {
  const requested = new Set<string>();
  for (const reference of profileRefs) {
    const row = await connection.get(`select field_kinds_json from reading_profiles
                 where id = ?1 and version = ?2 and review_status = 'approved'`, [reference.profileId, reference.profileVersion]) as SqlRow | undefined;
    if (row === undefined) throw new AiError('InvalidInput', '阅读画像版本不存在或未经审核');
    const fields = decode(strings, text(row, 'field_kinds_json'), '阅读画像字段记录已损坏');
    if (fields.length === 0 || fields.some(field => !OVERVIEW_FIELDS.includes(field))) throw new AiError('InvalidInput', '阅读画像包含未知字段'); for (const field of fields) requested.add(field);
  }
  const ordered = OVERVIEW_FIELDS.filter(field => requested.has(field)); validateContext(profileRefs, ordered); return [...ordered];
}
function validateContext(profileRefs: readonly AiReadingProfileRef[], fieldKinds: readonly string[]): void {
  const uniqueRefs = new Set(profileRefs.map(reference => `${reference.profileId}\0${reference.profileVersion}`)), uniqueFields = new Set(fieldKinds);
  if (profileRefs.length === 0 || profileRefs.length > 3 || uniqueRefs.size !== profileRefs.length || fieldKinds.length === 0 || fieldKinds.length > OVERVIEW_FIELDS.length || uniqueFields.size !== fieldKinds.length || fieldKinds.some(field => !OVERVIEW_FIELDS.includes(field))) throw new AiError('InvalidInput', 'AI 阅读画像上下文无效');
}
