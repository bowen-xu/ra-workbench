// Original execute/transaction.rs. Deferred settlement preserves rollback and unknown outcomes.
import type {DatabaseGuard} from '../../../data-interface/database.mts';
import type {Connection} from '../../../storage/connection.mts';
import {run as guarded} from '../../../data-interface/guarded-transaction.mts';
import {SafeDatabaseError} from '../../native/safe-database-error.mts';
import {AttachmentProgress, AttachmentFailure} from '../failure.mts';
export async function run<T>(guard: DatabaseGuard, body: (tx: Connection, progress: AttachmentProgress) => Promise<T>): Promise<T> {
  const result = await guarded(guard, async db => {
    const progress = new AttachmentProgress('begin'); let result: {Ok: T} | {Err: AttachmentFailure};
    try {
      const wasAutocommit = !db.inTransaction;
      try {await db.exec('BEGIN DEFERRED');} catch (cause) {if (wasAutocommit && db.inTransaction) progress.sql = 'unknown'; throw progress.sqlError(cause);}
      progress.sql = 'statementFailed'; let value: T;
      try {value = await body(db, progress);} catch (cause) {if (!(cause instanceof AttachmentFailure)) throw cause; await rollback(db, cause); throw cause;}
      progress.phase = 'commit';
      try {await db.exec('COMMIT');} catch (cause) {const error = progress.sqlError(cause); if (!db.inTransaction) error.progress.sql = 'unknown'; else await rollback(db, error); throw error;}
      if (db.inTransaction) {progress.sql = 'unknown'; throw progress.fail('storage_error', '附件事务未结算。');}
      result = {Ok: value};
    } catch (cause) {if (!(cause instanceof AttachmentFailure)) throw cause; result = {Err: cause};}
    return {value: result, unknown: 'Err' in result && result.Err.progress.sql === 'unknown'};
  });
  if ('Err' in result) throw result.Err; return result.Ok;
}
async function rollback(db: Connection, error: AttachmentFailure): Promise<void> {
  let cause: unknown = null; try {await db.exec('ROLLBACK');} catch (failure) {cause = failure;}
  if (cause === null && !db.inTransaction) error.progress.sql = 'rolledBack';
  else {error.progress.sql = 'unknown'; error.rollback = cause === null ? SafeDatabaseError.invariant('attachment_transaction_unsettled', 'rollback') : SafeDatabaseError.sql('rollback', cause);}
}
