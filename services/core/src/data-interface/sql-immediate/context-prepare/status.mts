import type {Database} from '../../database.mts';
import {DataRuntimeError} from '@research-assistant/data-runtime';
import {SqlImmediateFailure, diagnostic} from '../types.mts';
import {unmanaged, admissionError} from '../kernel.mts';
import * as receipts from '../receipts.mts';
import {identity, checkEpoch, replayIn} from '../context-prepare.mts';
import type {ContextPrepareIntent, ContextPrepareStatus} from '../context-prepare.mts';
import type {Prepared} from './mutation.mts';
export async function contextPrepareStatus(database: Database, command: ContextPrepareIntent): Promise<ContextPrepareStatus> {
  const id = identity(command); const operation = command.request.requestId;
  const owner = database.owner; if (!owner) throw unmanaged(operation);
  return owner.inspectionGuard(async snapshot => database.raw.run<ContextPrepareStatus>(async db => {
    let fence = {epoch: snapshot.accepted.epoch, position: snapshot.materialized}; checkEpoch(command, fence);
    const uncertain = (cause: string): ContextPrepareStatus => ({kind: 'unconfirmed', detail: diagnostic(operation, fence, 'context-prepare-status', cause)});
    if (db.inTransaction) return uncertain('sql_transaction_open');
    fence = await receipts.statusFence(db, operation, fence, snapshot.accepted.position);
    await receipts.checkCrossKind(db, operation, fence, 'context-prepare-status');
    const receipt = await receipts.lookupWithResult(db, id, fence, 'context-prepare-status', false);
    if (receipt) {
      const preview = await replayIn(db, command, fence, receipt);
      if (!preview) throw new SqlImmediateFailure('Corrupt', diagnostic(operation, fence, 'context-prepare-status', 'context_prepare_record_missing'));
      return {kind: 'committed', preview, receipt: receipt[0]};
    }
    return uncertain('context_prepare_worker_unconfirmed');
  })).catch(cause => {if (!(cause instanceof DataRuntimeError)) throw cause; throw admissionError(operation, cause);});
}
export async function replayContextPrepare(database: Database, command: ContextPrepareIntent): Promise<Prepared | null> {
  const id = identity(command); const operation = command.request.requestId; const owner = database.owner; if (!owner) throw unmanaged(operation);
  return owner.materializeGuard(async guard => database.raw.run(async db => {
    const fence = guard.fence(); checkEpoch(command, fence);
    if (db.inTransaction) {guard.block(); throw new SqlImmediateFailure('RecoveryRequired', diagnostic(operation, fence, 'context-prepare-replay', 'sql_transaction_already_open'));}
    try {
      await receipts.checkState(db, operation, fence, 'context-prepare-replay');
      await receipts.checkCrossKind(db, operation, fence, 'context-prepare-replay');
      const receipt = await receipts.lookupWithResult(db, id, fence, 'context-prepare-replay', false);
      const value = await replayIn(db, command, fence, receipt);
      return value ? [value, receipt![0]] as const : null;
    } catch (cause) {if (cause instanceof SqlImmediateFailure && cause.kind === 'Corrupt') guard.block(); throw cause;}
  })).catch(cause => {if (!(cause instanceof DataRuntimeError)) throw cause; throw admissionError(operation, cause);});
}
