// Original queue/admission_managed.rs: data guard remains fenced through the complete transaction.
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import type { DatabaseGuard } from '../../../data-interface/database.mts';
import { run } from '../../../data-interface/guarded-transaction.mts';
import { checkContextQueueAdmission, insertContextQueueAdmission, hasLegacyAdmission } from '../../../data-interface/sql-immediate/context-queue-admission.mts';
import { admitInTx, QueueStorageError } from '../../repository/input-queue.mts';
import { SqlImmediateFailure } from '../../../data-interface/sql-immediate/types.mts';
import type { Confirmation } from '../../queue-contract.mts';
import type { Request } from '../start.mts';
import { Error } from '../error.mts';
import { authorize, restorePreview, admissionError } from '../queue.mts';

function unknown(record: SubmissionRecord, phase: string, safeCause: string, error: unknown = null): Error {
  const sql = typeof error === 'object' && error !== null ? error : null;
  const code = sql !== null && 'code' in sql && typeof sql.code === 'string' && /^SQLITE_[A-Z_]+$/.test(sql.code) ? sql.code : null;
  const extended = code !== null && sql !== null && 'errno' in sql && typeof sql.errno === 'number' && Number.isSafeInteger(sql.errno) ? sql.errno : null;
  return new Error('QueueAdmissionUnknown', {
    conversation_id: record.conversation_id,
    request_id: record.request_id,
    phase,
    safe_cause: safeCause,
    sqlite_code: code,
    sqlite_extended_code: extended,
  });
}
type Outcome = {
  ok: true;
} | {
  ok: false;
  error: Error;
};

export async function admitManaged(guard: DatabaseGuard, record: SubmissionRecord, confirmation: Confirmation | null, resume: boolean): Promise<void> {
  const restored = await restorePreview(guard.raw, record);
  if (restored.queue === null && confirmation === null)
    return;
  if (restored.queue === null || confirmation === null || restored.queue.inputId !== confirmation.inputId) {
    throw new Error('ConfirmationMismatch');
  }
  const fence = guard.fence();
  if (fence === undefined)
    throw new Error('Unavailable');
  const request: Request = {
    conversationId: record.conversation_id,
    requestId: record.request_id,
    contextSnapshotId: record.context_snapshot_id,
    queue: confirmation,
    resumeQueue: resume,
  };
  const result = await run<Outcome>(guard, async (db) => {
    try {
      await db.exec('BEGIN IMMEDIATE');
    } catch (cause) {
      const open = db.inTransaction;
      return {
        value: {
          ok: false,
          error: open ? unknown(record, 'begin', 'sql_transaction_remains_open', cause) : new Error('Unavailable'),
        },
        unknown: open,
      };
    }
    let corrupt = false;
    let failure: Error | null = null;
    try {
      let receipt;
      try {
        receipt = await checkContextQueueAdmission(db, fence, request);
      } catch (cause) {
        if (!(cause instanceof SqlImmediateFailure))
          throw cause;
        if (cause.kind === 'Corrupt')
          corrupt = true;
        throw new Error(cause.kind === 'Conflict' ? 'ConfirmationMismatch' : 'Unavailable');
      }
      let business;
      try {
        business = await hasLegacyAdmission(db, request);
      } catch {
        throw new Error('Unavailable');
      }
      if (receipt !== business) {
        corrupt = receipt;
        throw new Error('Unavailable');
      }
      try {
        await admitInTx(db, record.conversation_id, record.request_id, confirmation.expectedRevision, confirmation.inputId, record.input, [], resume, db => authorize(db, record.conversation_id));
      } catch (cause) {
        if (!(cause instanceof QueueStorageError))
          throw cause;
        throw admissionError(cause);
      }
      if (!receipt) {
        try {
          await insertContextQueueAdmission(db, fence, request);
        } catch {
          throw new Error('Unavailable');
        }
      }
    } catch (cause) {
      if (!(cause instanceof Error))
        throw cause;
      failure = cause;
    }
    if (failure !== null) {
      let rollback: unknown = null;
      try {
        await db.exec('ROLLBACK');
      } catch (cause) {
        rollback = cause;
      }
      const uncertain = rollback !== null || db.inTransaction;
      return {
        value: {
          ok: false,
          error: uncertain ? unknown(record, 'rollback', rollback !== null ? 'sql_rollback_failed' : 'sql_transaction_remains_open', rollback) : failure,
        },
        unknown: uncertain || corrupt,
      };
    }
    try {
      await db.exec('COMMIT');
    } catch (cause) {
      if (db.inTransaction) {
        try {
          await db.exec('ROLLBACK');
        } catch { }
      }
      return {
        value: {
          ok: false,
          error: unknown(record, 'commit', 'sql_commit_outcome_unknown', cause),
        },
        unknown: true,
      };
    }
    if (db.inTransaction) {
      return {
        value: { ok: false, error: unknown(record, 'commit', 'sql_transaction_remains_open') },
        unknown: true,
      };
    }
    return { value: { ok: true }, unknown: false };
  });
  if (!result.ok)
    throw result.error;
}
