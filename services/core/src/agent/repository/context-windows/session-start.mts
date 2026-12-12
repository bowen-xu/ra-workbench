// Original context_windows/session_start.rs, c54f796: consume durable Compact SessionStart before executing hooks.
import { checkpoint, checkpoint_store } from '@research-assistant/agent-core/context';
import type { Connection } from '../../../storage/connection.mts';
import type { DatabaseGuard } from '../../../data-interface/database.mts';
import { run } from '../../../data-interface/guarded-transaction.mts';
import { ContextWindowError, readActive, isAncestor, MAX_CHECKPOINT_BYTES, sqlError, validate } from '../context-windows.mts';
import { mapError } from '../context-window-store.mts';
import { integer } from '../journal.mts';
import { uuid, extended } from './identity.mts';

async function supported(db: Connection): Promise<boolean> {
  try {
    return integer((await db.get("select exists(select 1 from sqlite_master where type='table' and name='agent_compact_session_start') as present"))?.present) !== 0n;
  } catch (cause) {
    throw sqlError(cause);
  }
}

export async function clear(db: Connection, conversation: string): Promise<void> {
  try {
    if (await supported(db)) {
      await db.run('delete from agent_compact_session_start where conversation_id=?1', [conversation]);
    }
  } catch (cause) {
    throw sqlError(cause);
  }
}

export async function enqueue(db: Connection, value: checkpoint.ContextCheckpoint): Promise<void> {
  try {
    if (await supported(db)) {
      await db.run('insert into agent_compact_session_start(conversation_id,window_id) values(?1,?2)', [value.conversation_id, value.window_id]);
    }
  } catch (cause) {
    throw sqlError(cause);
  }
}

export async function take(db: Connection, conversation: string): Promise<checkpoint.ContextCheckpoint | null> {
  try {
    await db.exec('BEGIN IMMEDIATE');
    try {
      const result = await takeOwned(db, conversation);
      await db.exec('COMMIT');
      return result;
    } finally {
      if (db.inTransaction) {
        try {
          await db.exec('ROLLBACK');
        } catch { /* Original Transaction Drop. */
          /* Original Transaction Drop. */
        }
      }
    }
  } catch (cause) {
    throw sqlError(cause);
  }
}

export async function takeOwned(db: Connection, conversation: string): Promise<checkpoint.ContextCheckpoint | null> {
  const active = await readActive(db, conversation);
  if (active === null) {
    await clear(db, conversation);
    return null;
  }
  try {
    for (;;) {
      const pending = await db.get('select ordinal,window_id from agent_compact_session_start where conversation_id=?1 order by ordinal limit 1', [conversation]);
      if (pending === undefined)
        return null;
      const windowId = uuid(pending.window_id);
      const ancestor = await isAncestor(db, conversation, active.window_id, windowId);
      await db.run('delete from agent_compact_session_start where ordinal=?1', [integer(pending.ordinal)]);
      if (!ancestor)
        continue;
      const row = await db.get('select checkpoint_json,schema_version from agent_context_checkpoints where conversation_id=?1 and id=?2', [conversation, windowId]);
      if (row === undefined || typeof row.checkpoint_json !== 'string') {
        throw new ContextWindowError('Storage');
      }
      if (Buffer.byteLength(row.checkpoint_json) > MAX_CHECKPOINT_BYTES) {
        throw new ContextWindowError('Invalid');
      }
      let value: checkpoint.ContextCheckpoint;
      try {
        value = checkpoint.ContextCheckpointSerde.decode(Buffer.from(row.checkpoint_json));
      } catch {
        throw new ContextWindowError('Invalid');
      }
      validate(value);
      if (value.conversation_id !== conversation || value.window_id !== windowId || BigInt(value.schema_version) !== integer(row.schema_version)) {
        throw new ContextWindowError('Invalid');
      }
      return value;
    }
  } catch (cause) {
    throw sqlError(cause);
  }
}

export async function takeManaged(guard: DatabaseGuard, conversation: string): Promise<checkpoint.ContextCheckpoint | null> {
  const diagnostic = (phase: string, safeCause: string, cause?: unknown) => new checkpoint_store.CheckpointStoreError('PersistenceDiagnostic', {
    conversation_id: conversation,
    phase,
    safe_cause: safeCause,
    sqlite_extended_code: extended(cause),
  });
  const result = await run<{
    readonly ok: true;
    readonly value: checkpoint.ContextCheckpoint | null;
  } | {
    readonly ok: false;
    readonly error: checkpoint_store.CheckpointStoreError;
  }>(guard, async (db) => {
    try {
      await db.exec('BEGIN IMMEDIATE');
    } catch (cause) {
      return {
        value: { ok: false as const, error: diagnostic('begin', 'sql_begin_failed', cause) },
        unknown: db.inTransaction,
      };
    }
    let value: checkpoint.ContextCheckpoint | null;
    try {
      value = await takeOwned(db, conversation);
    } catch (original) {
      let rollback: unknown;
      try {
        await db.exec('ROLLBACK');
      } catch (cause) {
        rollback = cause;
      }
      const unknown = rollback !== undefined || db.inTransaction;
      return {
        value: {
          ok: false as const,
          error: unknown ? diagnostic('rollback', rollback !== undefined ? 'sql_rollback_failed' : 'sql_transaction_remains_open', rollback) : mapError(sqlError(original)),
        },
        unknown,
      };
    }
    try {
      await db.exec('COMMIT');
    } catch (cause) {
      if (db.inTransaction) {
        try {
          await db.exec('rollback');
        } catch { /* Earlier commit remains unknown. */
          /* Earlier commit remains unknown. */
        }
      }
      return {
        value: {
          ok: false as const,
          error: diagnostic('commit', 'sql_commit_outcome_unknown', cause),
        },
        unknown: true,
      };
    }
    if (db.inTransaction) {
      return {
        value: {
          ok: false as const,
          error: diagnostic('commit', 'sql_transaction_remains_open'),
        },
        unknown: true,
      };
    }
    return { value: { ok: true as const, value }, unknown: false };
  });
  if (!result.ok)
    throw result.error;
  return result.value;
}
