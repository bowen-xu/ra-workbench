// Original core/ai/run_repository/preview.rs. Validation, model/scope reads and hashes retain their order.
import {createHash, randomUUID} from 'node:crypto';
import type {Connection} from '../../storage/connection.mts';
import type {GenerationPolicySource} from '../generation-policy.mts';
import type {JsonCredentialStore} from '../credential.mts';
import type {AiScopeItem, AiScopeItemDraft, AiTaskPreview, AiTaskSpecDraft, AiOverviewRetryContext, AiOverviewProfileContext, AiMatrixSynthesisContext, AiEvidencePreview} from '../model.mts';
import {ScopeIdentitySerde, TaskScopeFingerprintSerde} from './preview.wire.mts';
import * as llm from '../llm-configuration.mts';
import {getProviderSettings} from '../settings-repository.mts';
import {AiError} from '../error.mts';
import {text, optionalText, optionalInteger, requiredRow, type SqlRow} from '../sql-values.mts';
const trim = (value: string): string => value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');
export async function previewTask(policy: GenerationPolicySource, connection: Connection, credentials: JsonCredentialStore, draft: AiTaskSpecDraft): Promise<AiTaskPreview> {
  validateTask(policy, draft); const scope = await resolveTaskScope(connection, credentials, draft), items = scope.items; validateFixedTaskScope(draft.taskKind, items);
  const hash = scopeHash(draft, items, null, null, null);
  return scope.intoPreview(draft, hash, null, null, []);
}
export class ResolvedTaskScope {
  constructor(readonly providerId: string, readonly modelId: string, readonly reasoningEffort: string | null, readonly isCloud: boolean, readonly items: readonly AiScopeItem[]) {}
  intoPreview(draft: AiTaskSpecDraft, scopeHash: string, overviewProfile: AiOverviewProfileContext | null, matrixSynthesisContext: AiMatrixSynthesisContext | null, evidencePreview: readonly AiEvidencePreview[]): AiTaskPreview {
    return {taskKind: draft.taskKind, providerId: this.providerId, modelId: this.modelId, reasoningEffort: this.reasoningEffort, isCloud: this.isCloud, scopeHash, inputItemCount: BigInt(this.items.length), scopeItems: this.items, requiresCloudConsent: this.isCloud, evidencePreview, overviewProfile, suggestionCandidateKind: draft.suggestionCandidateKind, matrixSynthesisContext};
  }
}
export async function resolveTaskScope(connection: Connection, credentials: JsonCredentialStore, draft: AiTaskSpecDraft): Promise<ResolvedTaskScope> {
  let providerId: string, modelId: string, reasoningEffort: string | null, isCloud: boolean;
  if (draft.modelSelection !== null || trim(draft.providerId) === '') {
    const selection = await llm.resolveModelSelection(connection, draft.taskKind, draft.modelSelection), settings = await llm.generationSettings(connection, credentials, selection.providerId, selection.modelId);
    providerId = selection.providerId; modelId = selection.modelId; reasoningEffort = selection.reasoningEffort; isCloud = settings.isCloud;
  } else {const settings = await getProviderSettings(connection, credentials, draft.providerId); providerId = draft.providerId; modelId = settings.modelId; reasoningEffort = null; isCloud = settings.isCloud;}
  const seen = new Set<string>(), items: AiScopeItem[] = [];
  for (const [ordinal, requested] of draft.scopeItems.entries()) {const key = JSON.stringify([requested.itemKind, requested.objectId]); if (seen.has(key)) throw new AiError('InvalidInput', 'AI 任务范围包含重复对象'); seen.add(key); items.push(await resolveScopeItem(connection, requested, BigInt(ordinal)));}
  return new ResolvedTaskScope(providerId, modelId, reasoningEffort, isCloud, items);
}
interface ResolvedScopeIdentity {readonly parentObjectId: string | null; readonly contentSha256: string | null; readonly objectRevision: bigint | null; readonly sourceVersion: string}
function resolvedIdentity(row: SqlRow): ResolvedScopeIdentity {return {parentObjectId: optionalText(row, 'parent_object_id'), contentSha256: optionalText(row, 'content_sha256'), objectRevision: optionalInteger(row, 'object_revision'), sourceVersion: text(row, 'source_version')};}
async function resolveScopeItem(connection: Connection, requested: AiScopeItemDraft, ordinal: bigint): Promise<AiScopeItem> {
  if (trim(requested.objectId) === '' || Buffer.byteLength(requested.objectId) > 200) throw new AiError('InvalidInput', 'AI 范围对象 ID 无效'); let sql: string;
  switch (requested.itemKind) {
    case 'paper': sql = 'select null as parent_object_id, null as content_sha256, null as object_revision, updated_at as source_version from bibliographic_items where id = ?1'; break;
    case 'attachment': sql = `select a.item_id as parent_object_id, a.content_sha256, null as object_revision,
                        a.created_at || ':' || coalesce(j.updated_at, 'unindexed') as source_version
                 from attachments a left join full_text_index_jobs j on j.attachment_id = a.id
                 where a.id = ?1`; break;
    case 'note': sql = 'select page_id as parent_object_id, null as content_sha256, revision as object_revision, updated_at as source_version from note_blocks where id = ?1'; break;
    case 'anchor': sql = `select attachment_id as parent_object_id, content_sha256, selector_version as object_revision, created_at as source_version
                 from source_anchors where id = ?1`; break;
    default: throw new AiError('InvalidInput', '未知的 AI 范围对象类型');
  }
  const row = await connection.get(sql, [requested.objectId]) as SqlRow | undefined; if (row === undefined) throw new AiError('InvalidInput', 'AI 任务范围中的对象不存在');
  const resolved = resolvedIdentity(row), parent = resolved.parentObjectId, sha256 = resolved.contentSha256, revision = resolved.objectRevision;
  if (requested.parentObjectId !== null && requested.parentObjectId !== parent || requested.contentSha256 !== null && requested.contentSha256 !== sha256 || requested.objectRevision !== null && requested.objectRevision !== revision) throw new AiError('InvalidInput', 'AI 任务范围对象已变化，请重新预览');
  const snapshotHash = hashJson(ScopeIdentitySerde, {schema_version: 1, item_kind: requested.itemKind, object_id: requested.objectId, parent_object_id: parent, content_sha256: sha256, object_revision: revision, source_version: resolved.sourceVersion});
  const createdAt = text(await requiredRow(connection, "select strftime('%Y-%m-%dT%H:%M:%fZ', 'now') as value", []), 'value');
  return {id: randomUUID(), ordinal, itemKind: requested.itemKind, objectId: requested.objectId, parentObjectId: parent, contentSha256: sha256, objectRevision: revision, snapshotHash, createdAt};
}
function validateTask(policy: GenerationPolicySource, draft: AiTaskSpecDraft): void {validateTaskBeforePolicy(draft); policy.taskShape(draft);}
export function validateTaskBeforePolicy(draft: AiTaskSpecDraft): void {
  if (draft.taskKind !== 'provider_diagnostic'
    || Buffer.byteLength(draft.userGoal) > 2000 || trim(draft.pipelineVersion) === '' || trim(draft.promptVersion) === '' || draft.outputSchemaVersion < 1n || draft.maxInputTokens < 1n || draft.maxInputTokens > 1_000_000n || draft.maxOutputTokens < 1n || draft.maxOutputTokens > 100_000n || draft.timeoutMs < 1_000n || draft.timeoutMs > 300_000n) throw new AiError('InvalidInput', 'AI 任务参数无效');
}
export function validateFixedTaskScope(taskKind: string, items: readonly AiScopeItem[]): void {
  if (taskKind !== 'provider_diagnostic' || items.length !== 0) throw new AiError('InvalidInput', '任务类型与显式范围不匹配');
}
function hashJson<T>(serde: {encode(value: T): Uint8Array}, value: T): string {try {return createHash('sha256').update(serde.encode(value)).digest('hex');} catch {throw new AiError('InvalidInput', '无法规范化 AI 任务范围');}}
export function scopeHash(draft: AiTaskSpecDraft, items: readonly AiScopeItem[], retry: AiOverviewRetryContext | null, overviewProfile: AiOverviewProfileContext | null, matrixSynthesisContext: AiMatrixSynthesisContext | null): string {
  return hashJson(TaskScopeFingerprintSerde, {schema_version: 4, task_kind: draft.taskKind, item_snapshot_hashes: items.map(item => item.snapshotHash), overview_retry: retry, overview_profile: overviewProfile, suggestion_candidate_kind: draft.suggestionCandidateKind, matrix_synthesis_context: matrixSynthesisContext});
}
