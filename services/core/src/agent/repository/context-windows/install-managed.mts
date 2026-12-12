// Original context_windows/install_managed.rs, c54f796: cancellation, SQL settlement and Database admission remain one boundary.
import { checkpoint_store, checkpoint } from '@research-assistant/agent-core/context';
import type { DatabaseGuard } from '../../../data-interface/database.mts';
import { run } from '../../../data-interface/guarded-transaction.mts';
import type { AgentCancellation } from '../../cancellation.mts';
import { ContextWindowError, installIn, type Installation } from '../context-windows.mts';
import { mapError } from '../context-window-store.mts';
import { extended } from './identity.mts';

function diagnostic(conversation: string, phase: string, cause: string, error?: unknown): checkpoint_store.CheckpointStoreError {
  return new checkpoint_store.CheckpointStoreError('PersistenceDiagnostic', {
    conversation_id: conversation,
    phase,
    safe_cause: cause,
    sqlite_extended_code: extended(error),
  });
}
type Outcome<T, E> = {
  readonly ok: true;
  readonly value: T;
} | {
  readonly ok: false;
  readonly error: E;
};

export async function install(guard: DatabaseGuard, value: checkpoint.ContextCheckpoint, revision: bigint, cancellation: AgentCancellation | null): Promise<Installation> {
  const conversation = value.conversation_id;
  const result = await run<Outcome<Installation, unknown>>(guard, async (db) => {
    try {
      await db.exec('BEGIN IMMEDIATE');
    } catch (cause) {
      return {
        value: {
          ok: false as const,
          error: diagnostic(conversation, 'begin', 'sql_begin_failed', cause),
        },
        unknown: db.inTransaction,
      };
    }
    let installed: Outcome<Installation, unknown>;
    try {
      installed = { ok: true, value: await installIn(db, value, revision) };
    } catch (cause) {
      installed = { ok: false, error: cause };
    }
    if (!installed.ok || installed.value.kind !== 'installed') {
      let rollback: unknown;
      try {
        await db.exec('ROLLBACK');
      } catch (cause) {
        rollback = cause;
      }
      const unknown = rollback !== undefined || db.inTransaction;
      if (unknown) {
        return {
          value: {
            ok: false as const,
            error: diagnostic(conversation, 'rollback', rollback !== undefined ? 'sql_rollback_failed' : 'sql_transaction_remains_open', rollback),
          },
          unknown: true,
        };
      }
      return {
        value: installed.ok ? installed : {
          ok: false as const,
          error: installed.error instanceof ContextWindowError ? mapError(installed.error) : installed.error,
        },
        unknown: false,
      };
    }
    const commit = async (): Promise<Outcome<void, unknown>> => {
      try {
        await db.exec('COMMIT');
        return { ok: true, value: undefined };
      } catch (cause) {
        return { ok: false, error: cause };
      }
    };
    // This is the original Result<Result<_, SqlError>, cancellation>; SQL errors never become cancellation by observing a flag.
    const permitted = cancellation === null ? { ok: true, value: await commit() } : await cancellation.commitIfActive(commit);
    if (!permitted.ok) {
      // Original captured Transaction drops when the gate refuses the commit.
      if (db.inTransaction) {
        try {
          await db.exec('ROLLBACK');
        } catch { /* Actual connection state decides whether cancellation is known. */
          /* Actual connection state decides whether cancellation is known. */
        }
      }
      if (!db.inTransaction) {
        return {
          value: {
            ok: false as const,
            error: new checkpoint_store.CheckpointStoreError('Canceled'),
          },
          unknown: false,
        };
      }
      return {
        value: {
          ok: false as const,
          error: diagnostic(conversation, 'rollback', 'sql_transaction_remains_open'),
        },
        unknown: true,
      };
    }
    if (!permitted.value.ok) {
      if (db.inTransaction) {
        try {
          await db.exec('rollback');
        } catch { /* The failed commit outcome remains unknown. */
          /* The failed commit outcome remains unknown. */
        }
      }
      return {
        value: {
          ok: false as const,
          error: diagnostic(conversation, 'commit', 'sql_commit_outcome_unknown', permitted.value.error),
        },
        unknown: true,
      };
    }
    if (db.inTransaction) {
      return {
        value: {
          ok: false as const,
          error: diagnostic(conversation, 'commit', 'sql_transaction_remains_open'),
        },
        unknown: true,
      };
    }
    return {
      value: { ok: true as const, value: { kind: 'installed' } as const },
      unknown: false,
    };
  });
  if (!result.ok)
    throw result.error;
  return result.value;
}
