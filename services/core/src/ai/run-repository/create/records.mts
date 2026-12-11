// Original core/ai/run_repository/create/records.rs. Provisional projection is read before commit.
import type { Connection } from '../../../storage/connection.mts';
import type { AiRun, AiTaskSpecDraft, AiTaskPreview, AiOverviewRetryContext } from '../../model.mts';
import { AiError } from '../../error.mts';
import { boolean, requiredRow } from '../../sql-values.mts';
import { RunCreateIdentities, usesSharedAgentCompatibility } from '../create.mts';
import { getRun } from '../../run-repository.mts';
import { insertInWithIds } from '../../../agent/repository/legacy-ai-runs.mts';

export async function insertRunRecords(tx: Connection, draft: AiTaskSpecDraft, sharedSubmission: readonly [string, string] | null, identities: RunCreateIdentities, preview: AiTaskPreview, _retryContext: AiOverviewRetryContext | null): Promise<AiRun> {
  try {
    return await insertRecords(tx, draft, sharedSubmission, identities, preview);
  } catch (cause) {
    if (cause instanceof AiError)
      throw cause;
    throw AiError.fromDatabase(cause);
  }
}

async function insertRecords(tx: Connection, draft: AiTaskSpecDraft, sharedSubmission: readonly [string, string] | null, identities: RunCreateIdentities, preview: AiTaskPreview): Promise<AiRun> {
  const runId = identities.run;
  await insertRunRecord(tx, runId, draft, preview);
  const hasLegacyBindings = boolean(await requiredRow(tx, "select exists(select 1 from sqlite_master where type='table' and name='agent_legacy_ai_run_bindings') as value", []), 'value');
  if (hasLegacyBindings && usesSharedAgentCompatibility(draft.taskKind)) {
    if (sharedSubmission !== null) {
      const [conversationId, requestId] = sharedSubmission;
      if (!boolean(await requiredRow(tx, `select exists(select 1 from agent_submissions
                 where conversation_id = ?1 and request_id = ?2) as value`, [conversationId, requestId]), 'value')) {
        throw new AiError('InvalidInput', '共享提交身份不存在');
      }
      await tx.run(`insert into agent_legacy_ai_run_bindings
                 (ai_run_id, conversation_id, request_id, task_kind)
                 values (?1, ?2, ?3, ?4)`, [runId, conversationId, requestId, draft.taskKind]);
    } else {
      await insertInWithIds(tx, runId, draft.taskKind, identities.conversationCandidate, identities.request);
    }
  }
  for (const item of preview.scopeItems) {
    await tx.run(`insert into ai_scope_items
             (id, run_id, ordinal, item_kind, object_id, parent_object_id, content_sha256,
              object_revision, snapshot_hash, created_at)
             values (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9,
                     strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`, [
      item.id,
      runId,
      item.ordinal,
      item.itemKind,
      item.objectId,
      item.parentObjectId,
      item.contentSha256,
      item.objectRevision,
      item.snapshotHash,
    ]);
  }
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
                 strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`, [
    runId,
    draft.taskKind,
    preview.providerId,
    preview.modelId,
    preview.reasoningEffort,
    draft.pipelineVersion,
    draft.promptVersion,
    draft.outputSchemaVersion,
    draft.userGoal.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, ''),
    preview.scopeHash,
    preview.inputItemCount,
    draft.maxInputTokens,
    draft.maxOutputTokens,
    draft.timeoutMs,
    draft.cloudConsentVersion,
  ]);
}
