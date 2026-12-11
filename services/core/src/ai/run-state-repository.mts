// Original core/ai/run_state_repository.rs. Legacy terminal state follows the shared Agent journal.
import { randomUUID } from 'node:crypto';
import { normalizeUuid } from '@research-assistant/agent-core/conversation';
import type { Connection } from '../storage/connection.mts';
import type { DatabaseGuard } from '../data-interface/database.mts';
import { run as guardedRun } from '../data-interface/guarded-transaction.mts';
import { OwnedTransaction, type Outcome } from '../hbs-storage/boundary.mts';
import { SafeDatabaseError } from '../runtime-plugins/native/safe-database-error.mts';
import { readTurnOutcome } from '../agent/repository/projection.mts';
import { statusForOutcome } from '../agent/repository/legacy-ai-runs.mts';
import { AiError } from './error.mts';
import { transaction, requiredRow, boolean, integer, text, optionalText, type SqlRow } from './sql-values.mts';

const STAGE_KIND_PATTERN = /^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/u;
const RESERVED_STAGE_STATUSES = new Set(['draft', 'queued', 'needs_review', 'partial', 'failed', 'canceled']);

export async function requestCancel(connection: Connection, runId: string): Promise<boolean> {
  const changed = await connection.run(`update ai_runs set cancel_requested = 1,
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         where id = ?1 and status not in ('draft', 'needs_review', 'partial', 'failed', 'canceled')`, [runId]);
  if (BigInt(changed.changes) === 0n && !boolean(await requiredRow(connection, 'select exists(select 1 from ai_runs where id = ?1) as value', [runId]), 'value')) {
    throw new AiError('InvalidInput', '找不到 AI 运行');
  }
  return BigInt(changed.changes) === 1n;
}

export async function beginStage(connection: Connection, runId: string, stageKind: string, inputHash: string | null): Promise<string> {
  if (!STAGE_KIND_PATTERN.test(stageKind) || RESERVED_STAGE_STATUSES.has(stageKind)) {
    throw new AiError('InvalidInput', '无效的 AI 阶段类型');
  }
  return transaction(connection, async (tx) => {
    if (boolean(await requiredRow(tx, 'select cancel_requested from ai_runs where id = ?1', [runId]), 'cancel_requested')) {
      throw new AiError('Canceled');
    }
    const changed = await tx.run(`update ai_runs set status = ?2,
             started_at = coalesce(started_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         where id = ?1 and status not in ('draft', 'needs_review', 'partial', 'failed', 'canceled')`, [runId, stageKind]);
    if (BigInt(changed.changes) !== 1n) {
      throw new AiError('InvalidInput', 'AI 运行已终止');
    }
    const attempt = integer(await requiredRow(tx, `select coalesce(max(attempt), 0) + 1 as value from ai_run_stages
         where run_id = ?1 and stage_kind = ?2`, [runId, stageKind]), 'value');
    const stageId = randomUUID();
    await tx.run(`insert into ai_run_stages
         (id, run_id, stage_kind, attempt, status, input_hash, started_at, created_at)
         values (?1, ?2, ?3, ?4, 'running', ?5,
                 strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`, [stageId, runId, stageKind, attempt, inputHash]);
    return stageId;
  });
}

export interface StageCompletion {
  readonly outputHash: string | null;
  readonly inputTokens: bigint | null;
  readonly outputTokens: bigint | null;
  readonly durationMs: bigint;
}

export async function completeStage(connection: Connection, stageId: string, completion: StageCompletion): Promise<void> {
  const changed = await connection.run(`update ai_run_stages set status = 'succeeded', output_hash = ?2,
             input_tokens = ?3, output_tokens = ?4, duration_ms = ?5,
             finished_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         where id = ?1 and status = 'running'`, [
    stageId,
    completion.outputHash,
    completion.inputTokens,
    completion.outputTokens,
    completion.durationMs,
  ]);
  if (BigInt(changed.changes) !== 1n)
    throw new AiError('Canceled');
}

export async function failStage(connection: Connection, stageId: string, errorCode: string, errorMessage: string, durationMs: bigint): Promise<void> {
  const changed = await connection.run(`update ai_run_stages set status = 'failed', error_code = ?2, error_message = ?3,
             duration_ms = ?4, finished_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         where id = ?1 and status = 'running'`, [stageId, errorCode, errorMessage, durationMs]);
  if (BigInt(changed.changes) !== 1n)
    throw new AiError('Canceled');
}
type Usage = readonly [bigint, bigint, bigint, bigint] | null;

async function finishRunIn(tx: Connection, runId: string, status: string, errorCode: string | null, errorMessage: string | null, usage: Usage): Promise<void> {
  await ensureSharedRunOutcome(tx, runId, status);
  const [input, output, hit, miss] = usage ?? [0n, 0n, 0n, 0n];
  const changed = await tx.run(`update ai_runs set status = ?2, error_code = ?3, error_message = ?4,
             input_tokens = case when ?5 then ?6 else input_tokens end,
             output_tokens = case when ?5 then ?7 else output_tokens end,
             cache_hit_tokens = case when ?5 then ?8 else cache_hit_tokens end,
             cache_miss_tokens = case when ?5 then ?9 else cache_miss_tokens end,
             finished_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         where id = ?1 and status not in ('draft', 'needs_review', 'partial', 'failed', 'canceled')`, [runId, status, errorCode, errorMessage, usage !== null, input, output, hit, miss]);
  if (BigInt(changed.changes) !== 1n) {
    throw new AiError('RunTerminalConflict', runId);
  }
  await tx.run(`update ai_run_stages set status = case when ?2 = 'canceled' then 'canceled' else 'failed' end,
             error_code = ?3, error_message = ?4,
             finished_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         where run_id = ?1 and status in ('queued', 'running')`, [runId, status, errorCode, errorMessage]);
  if (boolean(await requiredRow(tx, "select exists(select 1 from sqlite_master where type='table' and name='agent_legacy_ai_run_bindings') as value", []), 'value')) {
    await tx.run('update agent_legacy_ai_run_bindings set terminal_status = ?2 where ai_run_id = ?1', [runId, status]);
  }
}

export async function finishRunGuarded(guard: DatabaseGuard, runId: string, status: string, errorCode: string | null, errorMessage: string | null, usage: Usage): Promise<void> {
  if (!['needs_review', 'partial', 'failed', 'canceled'].includes(status)) {
    throw new AiError('InvalidInput', '无效的 AI 运行终态');
  }
  if (guard.raw.inTransaction) {
    guard.requireRecovery();
    throw terminalUnknown(runId, 'begin', 'sql_transaction_already_open', null, null);
  }
  const result = await guardedRun(guard, db => finishRunGuardedTransaction(db, runId, status, errorCode, errorMessage, usage));
  if (!result.ok)
    throw result.error;
}
const dbError = (cause: unknown): AiError => cause instanceof AiError ? cause : AiError.fromDatabase(cause instanceof Error ? cause : new Error(String(cause)));

async function finishRunGuardedTransaction(connection: Connection, runId: string, status: string, errorCode: string | null, errorMessage: string | null, usage: Usage): Promise<{
  readonly value: Outcome<void, AiError>;
  readonly unknown: boolean;
}> {
  let tx: OwnedTransaction;
  try {
    tx = await OwnedTransaction.begin(connection);
  } catch (cause) {
    return connection.inTransaction ? {
      value: {
        ok: false,
        error: terminalUnknown(runId, 'begin', 'sql_begin_failed', cause, null),
      },
      unknown: true,
    } : { value: { ok: false, error: dbError(cause) }, unknown: false };
  }
  tx.ignoreDrop();
  try {
    await finishRunIn(tx.connection, runId, status, errorCode, errorMessage, usage);
  } catch (cause) {
    const error = dbError(cause);
    let rollback: unknown = null;
    try {
      await tx.rollback();
    } catch (failure) {
      rollback = failure;
    }
    if (rollback !== null || connection.inTransaction) {
      return {
        value: {
          ok: false,
          error: terminalUnknown(runId, 'rollback', rollback !== null ? 'sql_rollback_failed' : 'sql_transaction_remains_open', rollback, error.code()),
        },
        unknown: true,
      };
    }
    return { value: { ok: false, error }, unknown: false };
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
        error: terminalUnknown(runId, 'commit', cleanupFailed ? 'sql_commit_unknown_cleanup_failed' : 'sql_commit_outcome_unknown', cause, null),
      },
      unknown: true,
    };
  }
  if (connection.inTransaction) {
    return {
      value: {
        ok: false,
        error: terminalUnknown(runId, 'commit', 'sql_commit_left_transaction_open', null, null),
      },
      unknown: true,
    };
  }
  return { value: { ok: true, value: undefined }, unknown: false };
}

function terminalUnknown(runId: string, phase: string, safeCause: string, cause: unknown, priorCode: string | null): AiError {
  const safe = cause === null ? null : SafeDatabaseError.sql(phase, cause);
  return new AiError('RunTerminalUnknown', {
    runId,
    phase,
    safeCause,
    priorCode,
    sqliteCode: safe?.sqliteCode ?? null,
    sqliteExtendedCode: safe?.sqliteExtendedCode ?? null,
  });
}

export async function ensureSharedRunOutcome(connection: Connection, runId: string, legacyStatus: string): Promise<void> {
  if (!boolean(await requiredRow(connection, "select exists(select 1 from sqlite_master where type='table' and name='agent_legacy_ai_run_bindings') as value", []), 'value')) {
    return;
  }
  const binding = await connection.get('select conversation_id, request_id, candidate_id from agent_legacy_ai_run_bindings where ai_run_id = ?1', [runId]) as SqlRow | undefined;
  if (binding === undefined)
    return;
  const submission = await connection.get('select turn_id from agent_submissions where conversation_id = ?1 and request_id = ?2', [text(binding, 'conversation_id'), text(binding, 'request_id')]) as SqlRow | undefined;
  if (submission === undefined)
    throw new AiError('TemporaryUnavailable');
  let conversationId: string;
  let turnId: string;
  try {
    conversationId = normalizeUuid(text(binding, 'conversation_id'));
    turnId = normalizeUuid(text(submission, 'turn_id'));
  } catch {
    throw new AiError('TemporaryUnavailable');
  }
  const outcome = await readTurnOutcome(connection, conversationId, turnId);
  const validationFailed = boolean(await requiredRow(connection, `select exists(
            select 1 from ai_run_stages
            where run_id = ?1 and stage_kind = 'validating' and status = 'failed'
        ) as value`, [runId]), 'value');
  if (outcome === null || statusForOutcome(outcome, optionalText(binding, 'candidate_id') !== null, validationFailed) !== legacyStatus) {
    throw new AiError('TemporaryUnavailable');
  }
}
// Same Core bindings used by the original in-module regression tests.
export { finishRunIn };
