// Original browser-capture Deferred transaction and Core unknown-outcome admission fence.
import type {DatabaseGuard} from '../../../data-interface/database.mts';
import type {Connection} from '../../../storage/connection.mts';
import {run as guarded} from '../../../data-interface/guarded-transaction.mts';
import {SafeDatabaseError} from '../../native/safe-database-error.mts';
import {CaptureFailure} from '../failure.mts';
type Result<T> = {Ok: T} | {Err: CaptureFailure};
export async function run<T>(db: DatabaseGuard, operation: (tx: Connection) => Promise<T>): Promise<T> {
  const result = await guarded<Result<T>>(db, async connection => {
    const wasAutocommit = !connection.inTransaction;
    try {await connection.exec('BEGIN DEFERRED');} catch (cause) {const unknown = wasAutocommit && connection.inTransaction, error = CaptureFailure.from(cause); return {value: {Err: unknown ? unresolved(error, null) : error} as Result<T>, unknown};}
    let value: T;
    try {value = await operation(connection);} catch (cause) {if (!(cause instanceof CaptureFailure)) throw cause; return failed<T>(connection, cause);}
    try {await connection.exec('COMMIT');} catch (cause) {const error = CaptureFailure.from(cause); if (!connection.inTransaction) return {value: {Err: unresolved(error, null)} as Result<T>, unknown: true}; return failed<T>(connection, error);}
    if (connection.inTransaction) return {value: {Err: unresolved(new CaptureFailure('Technical', 'browser_capture_commit_unsettled'), null)} as Result<T>, unknown: true};
    return {value: {Ok: value} as Result<T>, unknown: false};
  }); if ('Err' in result) throw result.Err; return result.Ok;
}
async function failed<T>(connection: Connection, error: CaptureFailure): Promise<{value: Result<T>; unknown: boolean}> {
  let rollback: unknown = null; try {await connection.exec('ROLLBACK');} catch (cause) {rollback = cause;}
  if (rollback === null && !connection.inTransaction) return {value: {Err: error}, unknown: false};
  const safe = rollback === null ? SafeDatabaseError.invariant('browser_capture_rollback_unsettled', 'rollback') : SafeDatabaseError.sql('rollback', rollback);
  return {value: {Err: unresolved(error, safe)}, unknown: true};
}
function unresolved(cause: CaptureFailure, rollback: SafeDatabaseError | null): CaptureFailure {return new CaptureFailure('Unknown', cause, rollback);}
