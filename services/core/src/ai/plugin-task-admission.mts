// Generic preview and guarded run admission for plugin-declared `agent.aiTasks`.
// Keeps Core's AI ledger completely independent of domain-specific policy or
// generation-source ports.
import {createHash, randomUUID} from 'node:crypto';
import type {Connection} from '../storage/connection.mts';
import type {DatabaseGuard} from '../data-interface/database.mts';
import {run as guardedRun} from '../data-interface/guarded-transaction.mts';
import {SafeDatabaseError} from '../runtime-plugins/native/safe-database-error.mts';
import {OwnedTransaction, type Outcome} from '../hbs-storage/boundary.mts';
import type {JsonCredentialStore} from './credential.mts';
import {AiError} from './error.mts';
import * as llm from './llm-configuration.mts';
import type {AiRun, AiScopeItem, AiScopeItemDraft, AiTaskPreview, AiTaskSpecDraft} from './model.mts';
import {getRun} from './run-repository.mts';
import {RunCreateIdentities, bindConfirmedPreview} from './run-repository/create.mts';
import {ResolvedTaskScope, scopeHash} from './run-repository/preview.mts';
import {ScopeIdentitySerde} from './run-repository/preview.wire.mts';
import {getProviderSettings} from './settings-repository.mts';
import {requiredRow, text} from './sql-values.mts';
import {AI_TASK_KIND_PATTERN} from './task-registry.mts';

const MAX_SCOPE_ITEMS = 32;
const MAX_USER_GOAL_BYTES = 64_000;
const MAX_OBJECT_ID_BYTES = 200;
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/iu;
const CORE_DRAFT_FIELDS = new Set<string>([
  'taskKind',
  'providerId',
  'modelSelection',
  'userGoal',
  'pipelineVersion',
  'promptVersion',
  'outputSchemaVersion',
  'maxInputTokens',
  'maxOutputTokens',
  'timeoutMs',
  'scopeItems',
  'confirmedScopeHash',
  'cloudConsentVersion',
]);

const trim = (value: string): string => value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');

function validatePluginTaskDraft(draft: AiTaskSpecDraft): void {
  if (
    !AI_TASK_KIND_PATTERN.test(draft.taskKind)
    || Buffer.byteLength(draft.userGoal) > MAX_USER_GOAL_BYTES
    || trim(draft.pipelineVersion) === ''
    || trim(draft.promptVersion) === ''
    || draft.outputSchemaVersion < 1n
    || draft.maxInputTokens < 1n
    || draft.maxInputTokens > 1_000_000n
    || draft.maxOutputTokens < 1n
    || draft.maxOutputTokens > 100_000n
    || draft.timeoutMs < 1_000n
    || draft.timeoutMs > 300_000n
    || draft.scopeItems.length > MAX_SCOPE_ITEMS
  ) {
    throw new AiError('InvalidInput', 'AI 任务参数无效');
  }

  for (const [key, value] of Object.entries(draft as unknown as Record<string, unknown>)) {
    if (CORE_DRAFT_FIELDS.has(key)) continue;
    if (value === null || (Array.isArray(value) && value.length === 0)) continue;
    throw new AiError('InvalidInput', '插件 AI 任务不支持遗留专用参数');
  }
}

async function resolveOpaqueScopeItems(
  connection: Connection,
  requestedItems: readonly AiScopeItemDraft[],
): Promise<readonly AiScopeItem[]> {
  const seen = new Set<string>();
  const items: AiScopeItem[] = [];
  if (requestedItems.length === 0) return items;

  const createdAt = text(
    await requiredRow(connection, "select strftime('%Y-%m-%dT%H:%M:%fZ', 'now') as value", []),
    'value',
  );

  for (const [ordinal, requested] of requestedItems.entries()) {
    if (!AI_TASK_KIND_PATTERN.test(requested.itemKind)) {
      throw new AiError('InvalidInput', '无效的 AI 范围对象类型');
    }
    if (trim(requested.objectId) === '' || Buffer.byteLength(requested.objectId) > MAX_OBJECT_ID_BYTES) {
      throw new AiError('InvalidInput', 'AI 范围对象 ID 无效');
    }
    if (
      requested.parentObjectId !== null
      && (trim(requested.parentObjectId) === '' || Buffer.byteLength(requested.parentObjectId) > MAX_OBJECT_ID_BYTES)
    ) {
      throw new AiError('InvalidInput', 'AI 范围父对象 ID 无效');
    }
    if (requested.contentSha256 !== null && !SHA256_HEX_PATTERN.test(requested.contentSha256)) {
      throw new AiError('InvalidInput', 'AI 范围对象摘要无效');
    }
    if (requested.objectRevision !== null && requested.objectRevision < 0n) {
      throw new AiError('InvalidInput', 'AI 范围对象版本无效');
    }

    const key = JSON.stringify([requested.itemKind, requested.objectId]);
    if (seen.has(key)) throw new AiError('InvalidInput', 'AI 任务范围包含重复对象');
    seen.add(key);

    let snapshotHash: string;
    try {
      snapshotHash = createHash('sha256')
        .update(ScopeIdentitySerde.encode({
          schema_version: 1,
          item_kind: requested.itemKind,
          object_id: requested.objectId,
          parent_object_id: requested.parentObjectId,
          content_sha256: requested.contentSha256,
          object_revision: requested.objectRevision,
          source_version: 'opaque',
        }))
        .digest('hex');
    } catch {
      throw new AiError('InvalidInput', '无法规范化 AI 任务范围');
    }

    items.push({
      id: randomUUID(),
      ordinal: BigInt(ordinal),
      itemKind: requested.itemKind,
      objectId: requested.objectId,
      parentObjectId: requested.parentObjectId,
      contentSha256: requested.contentSha256,
      objectRevision: requested.objectRevision,
      snapshotHash,
      createdAt,
    });
  }
  return items;
}

export async function previewPluginAiTask(
  connection: Connection,
  credentials: JsonCredentialStore,
  draft: AiTaskSpecDraft,
): Promise<AiTaskPreview> {
  validatePluginTaskDraft(draft);

  let providerId: string;
  let modelId: string;
  let reasoningEffort: string | null;
  let isCloud: boolean;
  if (draft.modelSelection !== null || trim(draft.providerId) === '') {
    const selection = await llm.resolveModelSelection(connection, draft.taskKind, draft.modelSelection);
    const settings = await llm.generationSettings(connection, credentials, selection.providerId, selection.modelId);
    providerId = selection.providerId;
    modelId = selection.modelId;
    reasoningEffort = selection.reasoningEffort;
    isCloud = settings.isCloud;
  } else {
    const settings = await getProviderSettings(connection, credentials, draft.providerId);
    providerId = draft.providerId;
    modelId = settings.modelId;
    reasoningEffort = null;
    isCloud = settings.isCloud;
  }

  const items = await resolveOpaqueScopeItems(connection, draft.scopeItems);
  const resolved = new ResolvedTaskScope(providerId, modelId, reasoningEffort, isCloud, items);
  const hash = scopeHash(draft, items, null, null, null);
  return resolved.intoPreview(draft, hash, null, null, []);
}

function fromDatabase(cause: unknown): AiError {
  return cause instanceof AiError
    ? cause
    : AiError.fromDatabase(cause instanceof Error ? cause : new Error(String(cause)));
}

function creationUnknown(
  runId: string,
  phase: string,
  safeCause: string,
  cause: unknown,
  priorCode: string | null,
): AiError {
  const safe = cause === null ? null : SafeDatabaseError.sql(phase, cause);
  return new AiError('RunCreationUnknown', {
    runId,
    phase,
    safeCause,
    priorCode,
    sqliteCode: safe?.sqliteCode ?? null,
    sqliteExtendedCode: safe?.sqliteExtendedCode ?? null,
  });
}

async function settlePluginRunTransaction(
  connection: Connection,
  runId: string,
  operation: (tx: Connection) => Promise<AiRun>,
): Promise<{readonly value: Outcome<AiRun, AiError>; readonly unknown: boolean}> {
  let tx: OwnedTransaction;
  try {
    tx = await OwnedTransaction.begin(connection);
  } catch (cause) {
    return connection.inTransaction
      ? {value: {ok: false, error: creationUnknown(runId, 'begin', 'sql_begin_failed', cause, null)}, unknown: true}
      : {value: {ok: false, error: fromDatabase(cause)}, unknown: false};
  }
  tx.ignoreDrop();

  let run: AiRun;
  try {
    run = await operation(tx.connection);
  } catch (error) {
    const cause = fromDatabase(error);
    let rollbackError: unknown = null;
    try {
      await tx.rollback();
    } catch (failure) {
      rollbackError = failure;
    }
    if (rollbackError !== null || connection.inTransaction) {
      return {
        value: {
          ok: false,
          error: creationUnknown(
            runId,
            'rollback',
            rollbackError !== null ? 'sql_rollback_failed' : 'sql_transaction_remains_open',
            rollbackError,
            cause.code(),
          ),
        },
        unknown: true,
      };
    }
    return {value: {ok: false, error: cause}, unknown: false};
  }

  try {
    await tx.commit();
  } catch (cause) {
    let cleanupFailed = false;
    if (connection.inTransaction) {
      try {
        await connection.exec('rollback');
        cleanupFailed = connection.inTransaction;
      } catch {
        cleanupFailed = true;
      }
    }
    return {
      value: {
        ok: false,
        error: creationUnknown(
          runId,
          'commit',
          cleanupFailed ? 'sql_commit_unknown_cleanup_failed' : 'sql_commit_outcome_unknown',
          cause,
          null,
        ),
      },
      unknown: true,
    };
  }
  if (connection.inTransaction) {
    return {
      value: {ok: false, error: creationUnknown(runId, 'commit', 'sql_commit_left_transaction_open', null, null)},
      unknown: true,
    };
  }
  return {value: {ok: true, value: run}, unknown: false};
}

async function insertPluginRunRecords(
  tx: Connection,
  draft: AiTaskSpecDraft,
  identities: RunCreateIdentities,
  preview: AiTaskPreview,
): Promise<AiRun> {
  const runId = identities.run;
  await tx.run(
    `insert into ai_runs
     (id, task_kind, status, provider_id, model_id, reasoning_effort, pipeline_version, prompt_version,
      output_schema_version, user_goal, scope_hash, input_item_count, max_input_tokens,
      max_output_tokens, timeout_ms, cloud_consent_version, cloud_consented_at,
      created_at, updated_at)
     values (?1, ?2, 'queued', ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14,
             ?15, case when ?15 is null then null else strftime('%Y-%m-%dT%H:%M:%fZ', 'now') end,
             strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`,
    [
      runId,
      draft.taskKind,
      preview.providerId,
      preview.modelId,
      preview.reasoningEffort,
      draft.pipelineVersion,
      draft.promptVersion,
      draft.outputSchemaVersion,
      trim(draft.userGoal),
      preview.scopeHash,
      preview.inputItemCount,
      draft.maxInputTokens,
      draft.maxOutputTokens,
      draft.timeoutMs,
      draft.cloudConsentVersion,
    ],
  );

  for (const item of preview.scopeItems) {
    await tx.run(
      `insert into ai_scope_items
       (id, run_id, ordinal, item_kind, object_id, parent_object_id, content_sha256,
        object_revision, snapshot_hash, created_at)
       values (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9,
               strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`,
      [
        item.id,
        runId,
        item.ordinal,
        item.itemKind,
        item.objectId,
        item.parentObjectId,
        item.contentSha256,
        item.objectRevision,
        item.snapshotHash,
      ],
    );
  }

  return getRun(tx, runId);
}

export async function insertPluginAiRunGuarded(
  connection: DatabaseGuard,
  credentials: JsonCredentialStore,
  draft: AiTaskSpecDraft,
): Promise<AiRun> {
  const identities = new RunCreateIdentities(draft, randomUUID(), null);
  const runId = identities.run;
  if (connection.raw.inTransaction) {
    connection.requireRecovery();
    throw creationUnknown(runId, 'begin', 'sql_transaction_already_open', null, null);
  }
  const result = await guardedRun(connection, db =>
    settlePluginRunTransaction(db, runId, async tx => {
      identities.validate(draft, null);
      const preview = bindConfirmedPreview(draft, identities, await previewPluginAiTask(tx, credentials, draft));
      return insertPluginRunRecords(tx, draft, identities, preview);
    }),
  );
  if (!result.ok) throw result.error;
  return result.value;
}
