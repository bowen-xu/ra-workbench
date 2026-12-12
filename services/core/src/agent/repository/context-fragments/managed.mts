// Original context_fragments/managed.rs, c54f796: retain exact replay versus uncertain SQL settlement.
import { checkpoint_store } from '@research-assistant/agent-core/context';
import type { DatabaseGuard } from '../../../data-interface/database.mts';
import { ContextWindowError } from '../context-windows.mts';
import { recordIn, type FragmentBatch, type Recording } from '../context-fragments.mts';

const diagnostic = (conversation: string, phase: string, safe_cause: string, error: unknown = null): checkpoint_store.CheckpointStoreError => new checkpoint_store.CheckpointStoreError('PersistenceDiagnostic', {
  conversation_id: conversation,
  phase,
  safe_cause,
  sqlite_extended_code: error !== null && typeof error === 'object' && 'errno' in error ? Number(error.errno) : null,
});

export async function record(guard: DatabaseGuard, batch: FragmentBatch): Promise<Recording> {
  const db = guard.raw, conversation = batch.conversation_id;
  try {
    await db.exec('BEGIN IMMEDIATE');
  } catch (cause) {
    if (db.inTransaction)
      guard.requireRecovery();
    throw diagnostic(conversation, 'begin', 'sql_begin_failed', cause);
  }
  let result: Recording | undefined;
  let error: unknown;
  try {
    result = await recordIn(db, batch);
  } catch (cause) {
    error = cause;
  }
  if (result !== 'Recorded') {
    let rollback: unknown = null;
    try {
      await db.exec('ROLLBACK');
    } catch (cause) {
      rollback = cause;
    }
    if (rollback !== null || db.inTransaction) {
      guard.requireRecovery();
      throw diagnostic(conversation, 'rollback', rollback !== null ? 'sql_rollback_failed' : 'sql_transaction_remains_open', rollback);
    }
    if (error !== undefined) {
      if (error instanceof ContextWindowError) {
        throw new checkpoint_store.CheckpointStoreError(error.code === 'Storage' ? 'Unavailable' : error.code);
      }
      throw error;
    }
    return result as Recording;
  }
  try {
    await db.exec('COMMIT');
  } catch (cause) {
    if (db.inTransaction) {
      try {
        await db.exec('ROLLBACK');
      } catch { }
    }
    guard.requireRecovery();
    throw diagnostic(conversation, 'commit', 'sql_commit_outcome_unknown', cause);
  }
  if (db.inTransaction) {
    guard.requireRecovery();
    throw diagnostic(conversation, 'commit', 'sql_transaction_remains_open');
  }
  return 'Recorded';
}
