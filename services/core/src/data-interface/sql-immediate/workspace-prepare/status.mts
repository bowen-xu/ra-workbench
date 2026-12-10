import type {Database} from '../../database.mts';
import {DataRuntimeError} from '@research-assistant/data-runtime';
import {MutexPoisonedError} from '../../../storage/synchronization.mts';
import {SqlImmediateFailure, diagnostic} from '../types.mts';
import {admissionError, unmanaged} from '../kernel.mts';
import * as receipts from '../receipts.mts';
import {committedIn, failure, recordIn} from '../workspace-prepare.mts';
import {identity} from './types.mts';
import type {WorkspacePrepareIntent, WorkspacePrepareStatus} from './types.mts';
export async function workspacePrepareStatus(database: Database, command: WorkspacePrepareIntent): Promise<WorkspacePrepareStatus> {
  const intent = identity(command); const owner = database.owner; if (!owner) throw unmanaged(command.operation());
 let deferredConflict: SqlImmediateFailure | undefined;
 try {
  const inspected = await owner.inspectionGuard(async snapshot => {
   try {return {kind: 'value' as const, value: await database.raw.run<WorkspacePrepareStatus>(async connection => {
    let fence = {epoch: snapshot.accepted.epoch, position: snapshot.materialized};
    const uncertain = (cause: string): WorkspacePrepareStatus => ({kind: 'unconfirmed', detail: diagnostic(command.operation(), fence, 'workspace-prepare-status', cause)});
    if (connection.inTransaction) return uncertain('sql_transaction_open');
    fence = await receipts.statusFence(connection, command.operation(), fence, snapshot.accepted.position);
    await receipts.checkCrossKind(connection, command.operation(), fence, 'workspace-prepare-status');
    const receipt = await receipts.lookup(connection, intent, fence, 'workspace-prepare-status');
    if (receipt) {
      const fact = await committedIn(connection, command, fence);
      if (fact.kind === 'present') return {kind: 'committed', record: fact.record, receipt};
      return {kind: 'unconfirmed', detail: diagnostic(command.operation(), receipt.sqlFence, 'workspace-prepare-status', 'workspace_prepare_result_deleted')};
    }
    if (snapshot.accepted.position > fence.position) return uncertain('workspace_prepare_pending_prefix_unconfirmed');
    if (snapshot.blocked) return uncertain('owner_blocked_receipt_unconfirmed');
    if (snapshot.closed) return uncertain('owner_closed_receipt_unconfirmed');
    if (await recordIn(connection, command, fence)) return uncertain('legacy_prepare_without_intent_proof');
    return {kind: 'notFound'};
   }).catch(cause => {if (!(cause instanceof MutexPoisonedError)) throw cause; throw failure(command, {epoch: snapshot.accepted.epoch, position: snapshot.materialized}, 'workspace-prepare-status', 'sql_mutex_poisoned');})};}
   catch (cause) {if (cause instanceof SqlImmediateFailure && cause.kind === 'Conflict') {deferredConflict = cause; return {kind: 'conflict' as const};} throw cause;}
  });
  if (deferredConflict) throw deferredConflict;
  if (inspected.kind === 'conflict') throw new Error('deferred conflict was not captured');
  return inspected.value;
 } catch(cause) {
  if (deferredConflict) throw deferredConflict;
  if (!(cause instanceof DataRuntimeError)) throw cause;
  throw admissionError(command.operation(), cause);
 }
}
