import {currentSqlFault, withCurrentSqlFault, withoutSqlFault} from './testing-faults.mts';
import {DataRuntimeError} from '@research-assistant/data-runtime';
import type {ReadFence} from '@research-assistant/data-runtime';
import type {Connection} from '../../storage/connection.mts';
import {MutexPoisonedError} from '../../storage/synchronization.mts';
import type {Database} from '../database.mts';
import {SqlImmediateDiagnostic, SqlImmediateFailure, diagnostic} from './types.mts';
import type {ReceiptIdentity, SqlImmediateReceipt, SqlImmediateStatus} from './types.mts';
import * as receipts from './receipts.mts';

/** Original private transaction shell; only typed registration modules call this. */
export async function executeSql(database: Database, operationId: string,
  register: (transaction: Connection, fence: ReadFence) => Promise<SqlImmediateReceipt>): Promise<SqlImmediateReceipt> {
  const owner = database.owner;
  if (!owner) throw unmanaged(operationId);
  let entered = false;
  try {
    const fault = currentSqlFault();
    return await withoutSqlFault(() => owner.materializeGuard(async admission => {
      entered = true; const fence = admission.fence();
      const sql = await database.raw.acquire().catch(cause => {
        admission.block();
        if (!(cause instanceof MutexPoisonedError)) throw cause;
        throw new SqlImmediateFailure('RecoveryRequired', diagnostic(operationId, fence, 'sql-lock', 'sql_mutex_poisoned'));
      }); const connection = sql.value;
      try {
        if (connection.inTransaction) {
          admission.block(); throw new SqlImmediateFailure('RecoveryRequired', diagnostic(operationId, fence, 'begin', 'sql_transaction_already_open'));
        }
        try {await connection.exec('begin immediate;');}
        catch (cause) {
          const detail = diagnostic(operationId, fence, 'begin', 'sql_begin_failed').sqlite(cause);
          if (connection.inTransaction) {admission.block(); throw new SqlImmediateFailure('Unknown', detail);}
          throw new SqlImmediateFailure('Unavailable', detail);
        }
        let receipt: SqlImmediateReceipt;
        try {receipt = await withCurrentSqlFault(fault, () => register(connection, fence));}
        catch (failure) {
          // An unexpected exception is the original unwind boundary: preserve the
          // open transaction and block the owner, without guessing its outcome.
          if (!(failure instanceof SqlImmediateFailure)) {admission.block(); sql.poison(); throw failure;}
          try {await connection.exec('rollback;');}
          catch (cause) {admission.block(); throw new SqlImmediateFailure('Unknown', diagnostic(operationId, fence, 'rollback', 'sql_rollback_failed').sqlite(cause));}
          if (connection.inTransaction) {admission.block(); throw new SqlImmediateFailure('Unknown', diagnostic(operationId, fence, 'rollback', 'sql_transaction_remains_open'));}
          if (failure.kind === 'Corrupt') admission.block();
          throw failure;
        }
        if (fault.kind === 'pause') {fault.entered(); await fault.proceed;}
        if (fault.kind === 'beforeCommit' || fault.kind === 'rollback') {
          if (fault.kind === 'beforeCommit') await connection.exec('rollback;');
          admission.block();
          throw new SqlImmediateFailure('Unknown', diagnostic(operationId, fence,
            fault.kind === 'rollback' ? 'rollback' : 'commit',
            fault.kind === 'rollback' ? 'injected_rollback_failure' : 'injected_commit_outcome_unknown'));
        }
        try {await connection.exec('commit;');}
        catch (cause) {
          admission.block();
          const detail = diagnostic(operationId, fence, 'commit', 'sql_commit_outcome_unknown').sqlite(cause);
          if (connection.inTransaction) {
            try {await connection.exec('rollback;'); if (connection.inTransaction) detail.safeCause = 'sql_commit_unknown_cleanup_failed';}
            catch {detail.safeCause = 'sql_commit_unknown_cleanup_failed';}
          }
          throw new SqlImmediateFailure('Unknown', detail);
        }
        if (fault.kind === 'afterCommit') {
          admission.block(); throw new SqlImmediateFailure('Unknown', diagnostic(operationId, fence, 'commit', 'injected_commit_acknowledgement_lost'));
        }
        if (connection.inTransaction) {admission.block(); throw new SqlImmediateFailure('Unknown', diagnostic(operationId, fence, 'commit', 'sql_commit_left_transaction_open'));}
        return receipt;
      } finally {sql.release();}
    }));
  } catch (cause) {
    if (entered) throw cause;
    const snapshot = await owner.inspect().catch(() => undefined);
    const fence = snapshot ? {epoch: snapshot.accepted.epoch, position: snapshot.materialized} : undefined;
    throw admissionError(operationId, cause, fence);
  }
}

/** Status never materializes, repairs, rolls back, or clears unknown state. */
export async function sqlOperationStatus(database: Database, identity: ReceiptIdentity): Promise<SqlImmediateStatus> {
  const owner = database.owner; if (!owner) throw unmanaged(identity.operationId);
  return owner.inspectionGuard(async snapshot => {
    const cached = {epoch: snapshot.accepted.epoch, position: snapshot.materialized};
    try {return await database.raw.run(async connection => {
    let fence = {epoch: snapshot.accepted.epoch, position: snapshot.materialized};
    if (connection.inTransaction) return {kind: 'unconfirmed', epoch: fence.epoch, sqlFence: fence,
      blocked: snapshot.blocked, closed: snapshot.closed, reason: 'sql_transaction_open'};
    fence = await receipts.statusFence(connection, identity.operationId, fence, snapshot.accepted.position);
    await receipts.checkCrossKind(connection, identity.operationId, fence, 'status');
    const receipt = await receipts.lookup(connection, identity, fence, 'status');
    if (receipt) return {kind: 'committed', receipt};
    if (snapshot.blocked) return {kind: 'unconfirmed', epoch: fence.epoch, sqlFence: fence,
      blocked: true, closed: snapshot.closed, reason: 'owner_blocked_receipt_unconfirmed'};
    return {kind: 'noSqlReceipt', epoch: fence.epoch, sqlFence: fence, closed: snapshot.closed};
    });} catch (cause) {
      if (!(cause instanceof MutexPoisonedError)) throw cause;
      throw new SqlImmediateFailure('RecoveryRequired', diagnostic(identity.operationId, cached, 'status', 'sql_mutex_poisoned'));
    }
  });
}
export function unmanaged(id: string): SqlImmediateFailure {
  return new SqlImmediateFailure('Unmanaged', SqlImmediateDiagnostic.forOperation(id, undefined, 'admission', 'managed_owner_required'));
}
export function admissionError(id: string, error: unknown, fence?: ReadFence): SqlImmediateFailure {
  const causes: Record<string, string> = {data_recovery_required: 'owner_recovery_required', data_owner_closed: 'owner_closed',
    data_projection_failed: 'pending_projection_failed', data_commit_unknown: 'prior_log_commit_unknown', data_accepted_incomplete: 'prior_log_accept_incomplete'};
  const cause = error instanceof DataRuntimeError ? causes[error.code] ?? 'owner_admission_failed' : 'owner_admission_failed';
  return new SqlImmediateFailure('RecoveryRequired', SqlImmediateDiagnostic.forOperation(id, fence, 'admission', cause));
}
