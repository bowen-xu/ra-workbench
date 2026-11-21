// Original core/ai/run_repository/create/records.rs. Provisional projection is read before commit.
import type {Connection} from '../../../storage/connection.mts';
import type {AiRun, AiTaskSpecDraft, AiTaskPreview, AiOverviewRetryContext} from '../../model.mts';
import type {PaperGenerationSource} from '../../paper-generation-admission.mts';
import {AiError} from '../../error.mts';
import {boolean, requiredRow} from '../../sql-values.mts';
import {RunCreateIdentities, usesSharedAgentCompatibility} from '../create.mts';
import {getRun} from '../../run-repository.mts';
import {insertBinding} from '../../portrait-conversations.mts';
import {insertInWithIds} from '../../../agent/repository/legacy-ai-runs.mts';
import {insertRetryContext} from '../../overview-retry-repository.mts';
import {insertOverviewProfile} from '../../overview-profile-repository.mts';
import {insertSuggestionContext} from '../../suggestion-context-repository.mts';
import {insertMatrixSynthesisContext} from '../../matrix-synthesis-context-repository.mts';
export async function insertRunRecords(source: PaperGenerationSource, tx: Connection, draft: AiTaskSpecDraft, sharedSubmission: readonly [string, string] | null, identities: RunCreateIdentities, preview: AiTaskPreview, retryContext: AiOverviewRetryContext | null): Promise<AiRun> {
  try {return await insertRecords(source, tx, draft, sharedSubmission, identities, preview, retryContext);}
  catch (cause) {if (cause instanceof AiError) throw cause; throw AiError.fromDatabase(cause);}
}
async function insertRecords(source: PaperGenerationSource, tx: Connection, draft: AiTaskSpecDraft, sharedSubmission: readonly [string, string] | null, identities: RunCreateIdentities, preview: AiTaskPreview, retryContext: AiOverviewRetryContext | null): Promise<AiRun> {
  const runId = identities.run; await insertRunRecord(tx, runId, draft, preview);
  const hasLegacyBindings = boolean(await requiredRow(tx, "select exists(select 1 from sqlite_master where type='table' and name='agent_legacy_ai_run_bindings') as value", []), 'value');
  if (hasLegacyBindings && usesSharedAgentCompatibility(draft.taskKind)) {
    if (sharedSubmission !== null) {
      const [conversationId, requestId] = sharedSubmission;
      if (!boolean(await requiredRow(tx, `select exists(select 1 from agent_submissions
                 where conversation_id = ?1 and request_id = ?2) as value`, [conversationId, requestId]), 'value')) throw new AiError('InvalidInput', '结构化阅读共享提交身份不存在');
      await tx.run(`insert into agent_legacy_ai_run_bindings
                 (ai_run_id, conversation_id, request_id, task_kind)
                 values (?1, ?2, ?3, ?4)`, [runId, conversationId, requestId, draft.taskKind]);
    } else if (draft.taskKind === 'paper_profile_classification') {
      const paperId = preview.scopeItems[0]?.parentObjectId; if (paperId == null) throw new AiError('InvalidInput', '画像任务缺少所属文献');
      await insertBinding(source, tx, runId, paperId, identities.conversationCandidate, identities.request);
    } else await insertInWithIds(tx, runId, draft.taskKind, identities.conversationCandidate, identities.request);
  }
  for (const item of preview.scopeItems) await tx.run(`insert into ai_scope_items
             (id, run_id, ordinal, item_kind, object_id, parent_object_id, content_sha256,
              object_revision, snapshot_hash, created_at)
             values (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9,
                     strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`, [item.id, runId, item.ordinal, item.itemKind, item.objectId, item.parentObjectId, item.contentSha256, item.objectRevision, item.snapshotHash]);
  if (retryContext !== null) await insertRetryContext(tx, runId, retryContext);
  if (preview.overviewProfile !== null) await insertOverviewProfile(tx, runId, preview.overviewProfile);
  if (preview.suggestionCandidateKind !== null) await insertSuggestionContext(tx, runId, preview.suggestionCandidateKind);
  if (preview.matrixSynthesisContext !== null) await insertMatrixSynthesisContext(tx, runId, preview.matrixSynthesisContext);
  return getRun(tx, runId);
}
async function insertRunRecord(tx: Connection, runId: string, draft: AiTaskSpecDraft, preview: AiTaskPreview): Promise<void> {
  await tx.run(`insert into ai_runs
         (id, task_kind, status, provider_id, model_id, reasoning_effort, pipeline_version, prompt_version,
          output_schema_version, user_goal, scope_hash, input_item_count, max_input_tokens,
          max_output_tokens, timeout_ms, cloud_consent_version, cloud_consented_at,
          created_at, updated_at)
         values (?1, ?2, 'queued', ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14,
                 ?15, case when ?15 is null then null else strftime('%Y-%m-%dT%H:%M:%fZ', 'now') end,
                 strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`, [runId, draft.taskKind, preview.providerId, preview.modelId, preview.reasoningEffort, draft.pipelineVersion, draft.promptVersion, draft.outputSchemaVersion, draft.userGoal.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, ''), preview.scopeHash, preview.inputItemCount, draft.maxInputTokens, draft.maxOutputTokens, draft.timeoutMs, draft.cloudConsentVersion]);
}
