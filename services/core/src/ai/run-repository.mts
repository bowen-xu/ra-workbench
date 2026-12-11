// Original core/ai/run_repository.rs. Shared journal projection is authoritative for migrated runs.
import { normalizeUuid, type ConversationId } from '@research-assistant/agent-core/conversation';
import type { TurnOutcome } from '@research-assistant/agent-core/protocol';
import type { Connection } from '../storage/connection.mts';
import type { AiRun, AiRunStage, AiScopeItem } from './model.mts';
import * as bindings from '../agent/repository/legacy-ai-runs.mts';
import { readTurnOutcome } from '../agent/repository/projection.mts';
import { AiError } from './error.mts';
import { text, optionalText, integer, optionalInteger, boolean, requiredRow, type SqlRow } from './sql-values.mts';

export { previewTask, resolveTaskScope, scopeHash, validateFixedTaskScope, validateTaskBeforePolicy } from './run-repository/preview.mts';
export { RunCreateIdentities, insertPreparedRunGuarded, insertRunGuarded, usesSharedAgentCompatibility } from './run-repository/create.mts';

export async function getRun(connection: Connection, runId: string): Promise<AiRun> {
  const row = await connection.get(`select id, task_kind, status, provider_id, model_id, reasoning_effort, pipeline_version, prompt_version,
                output_schema_version, user_goal, scope_hash, input_item_count, max_input_tokens,
                max_output_tokens, timeout_ms, cloud_consent_version, cloud_consented_at,
                cancel_requested, input_tokens, output_tokens, cache_hit_tokens, cache_miss_tokens,
                error_code, error_message, created_at, started_at, finished_at, updated_at
         from ai_runs where id = ?1`, [runId]) as SqlRow | undefined;
  if (row === undefined)
    throw new AiError('InvalidInput', '找不到 AI 运行');
  let run: AiRun = {
    ...runFromRow(row),
    scopeItems: await listScopeItems(connection, runId),
    stages: await listStages(connection, runId),
  };
  const hasLegacyBindings = boolean(await requiredRow(connection, "select exists(select 1 from sqlite_master where type='table' and name='agent_legacy_ai_run_bindings') as value", []), 'value');
  if (hasLegacyBindings) {
    let normalized: string;
    try {
      normalized = normalizeUuid(runId);
    } catch {
      throw new AiError('TemporaryUnavailable');
    }
    const binding = await bindings.read(connection, normalized);
    if (binding !== null) {
      run = {
        ...run,
        sharedConversationId: binding.conversation_id,
        sharedRequestId: binding.request_id,
      };
      const turnId = await sharedTurnId(connection, binding.conversation_id, binding.request_id);
      if (turnId !== null) {
        const outcome = await readTurnOutcome(connection, binding.conversation_id, turnId);
        if (outcome !== null) {
          run = {
            ...run,
            sharedTurnId: turnId,
            sharedTurnOutcome: sharedOutcomeLabel(outcome),
          };
          const status = bindings.statusForOutcome(outcome, binding.candidate_id !== null, run.stages.some(stage => stage.stageKind === 'validating' && stage.status === 'failed'));
          if (status !== null)
            run = { ...run, status };
        }
      }
      run = {
        ...run,
        sharedCandidateId: binding.candidate_id,
        sharedTerminalStatus: binding.terminal_status,
      };
    }
  }
  return run;
}

export function sharedOutcomeLabel(outcome: TurnOutcome): string {
  switch (outcome) {
    case 'completed': return 'completed';
    case 'failed': return 'failed';
    case 'canceled': return 'canceled';
    case 'interrupted': return 'interrupted';
  }
}

export async function listRuns(connection: Connection, limit: bigint): Promise<AiRun[]> {
  if (limit < 1n || limit > 100n)
    throw new AiError('InvalidInput', '运行列表数量无效');
  const rows = await connection.all('select id from ai_runs order by created_at desc limit ?1', [limit]) as SqlRow[];
  const runs: AiRun[] = [];
  for (const row of rows)
    runs.push(await getRun(connection, text(row, 'id')));
  return runs;
}

function runFromRow(row: SqlRow): AiRun {
  return {
    id: text(row, 'id'),
    taskKind: text(row, 'task_kind'),
    status: text(row, 'status'),
    providerId: text(row, 'provider_id'),
    modelId: text(row, 'model_id'),
    reasoningEffort: optionalText(row, 'reasoning_effort'),
    pipelineVersion: text(row, 'pipeline_version'),
    promptVersion: text(row, 'prompt_version'),
    outputSchemaVersion: integer(row, 'output_schema_version'),
    userGoal: text(row, 'user_goal'),
    scopeHash: text(row, 'scope_hash'),
    inputItemCount: integer(row, 'input_item_count'),
    maxInputTokens: integer(row, 'max_input_tokens'),
    maxOutputTokens: integer(row, 'max_output_tokens'),
    timeoutMs: integer(row, 'timeout_ms'),
    cloudConsentVersion: optionalText(row, 'cloud_consent_version'),
    cloudConsentedAt: optionalText(row, 'cloud_consented_at'),
    cancelRequested: boolean(row, 'cancel_requested'),
    inputTokens: optionalInteger(row, 'input_tokens'),
    outputTokens: optionalInteger(row, 'output_tokens'),
    cacheHitTokens: optionalInteger(row, 'cache_hit_tokens'),
    cacheMissTokens: optionalInteger(row, 'cache_miss_tokens'),
    errorCode: optionalText(row, 'error_code'),
    errorMessage: optionalText(row, 'error_message'),
    createdAt: text(row, 'created_at'),
    startedAt: optionalText(row, 'started_at'),
    finishedAt: optionalText(row, 'finished_at'),
    updatedAt: text(row, 'updated_at'),
    scopeItems: [],
    stages: [],
    overviewRetry: null,
    overviewProfile: null,
    suggestionCandidateKind: null,
    matrixSynthesisContext: null,
    sharedConversationId: null,
    sharedRequestId: null,
    sharedTurnId: null,
    sharedTurnOutcome: null,
    sharedCandidateId: null,
    sharedTerminalStatus: null,
  };
}

async function sharedTurnId(connection: Connection, conversationId: ConversationId, requestId: string): Promise<string | null> {
  let row: SqlRow | undefined;
  try {
    row = await connection.get<SqlRow>('select turn_id from agent_submissions where conversation_id=?1 and request_id=?2', [conversationId, requestId]);
  } catch (cause) {
    throw AiError.fromDatabase(cause);
  }
  if (row === undefined)
    return null;
  try {
    return normalizeUuid(text(row, 'turn_id'));
  } catch {
    throw AiError.fromDatabase(new Error('Invalid query'));
  }
}

async function listScopeItems(connection: Connection, runId: string): Promise<AiScopeItem[]> {
  return (await connection.all('select id, ordinal, item_kind, object_id, parent_object_id, content_sha256, object_revision, snapshot_hash, created_at from ai_scope_items where run_id = ?1 order by ordinal', [runId]) as SqlRow[]).map(row => ({
    id: text(row, 'id'),
    ordinal: integer(row, 'ordinal'),
    itemKind: text(row, 'item_kind'),
    objectId: text(row, 'object_id'),
    parentObjectId: optionalText(row, 'parent_object_id'),
    contentSha256: optionalText(row, 'content_sha256'),
    objectRevision: optionalInteger(row, 'object_revision'),
    snapshotHash: text(row, 'snapshot_hash'),
    createdAt: text(row, 'created_at'),
  }));
}

async function listStages(connection: Connection, runId: string): Promise<AiRunStage[]> {
  return (await connection.all('select id, run_id, stage_kind, attempt, status, input_hash, output_hash, input_tokens, output_tokens, duration_ms, error_code, error_message, started_at, finished_at, created_at from ai_run_stages where run_id = ?1 order by created_at, attempt', [runId]) as SqlRow[]).map(row => ({
    id: text(row, 'id'),
    runId: text(row, 'run_id'),
    stageKind: text(row, 'stage_kind'),
    attempt: integer(row, 'attempt'),
    status: text(row, 'status'),
    inputHash: optionalText(row, 'input_hash'),
    outputHash: optionalText(row, 'output_hash'),
    inputTokens: optionalInteger(row, 'input_tokens'),
    outputTokens: optionalInteger(row, 'output_tokens'),
    durationMs: optionalInteger(row, 'duration_ms'),
    errorCode: optionalText(row, 'error_code'),
    errorMessage: optionalText(row, 'error_message'),
    startedAt: optionalText(row, 'started_at'),
    finishedAt: optionalText(row, 'finished_at'),
    createdAt: text(row, 'created_at'),
  }));
}
