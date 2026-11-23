import {MutexPoisonedError} from '../../../storage/synchronization.mts';
import type {Database} from '../../database.mts';
import {DataRuntimeError} from '@research-assistant/data-runtime';
import {SqlImmediateFailure, diagnostic} from '../types.mts';
import {admissionError, unmanaged} from '../kernel.mts';
import * as receipts from '../receipts.mts';
import * as inputQueue from '../../../agent/repository/input-queue.mts';
import {deleted, frozen, raw} from '../queue-edit.mts';
import type {EditState} from '../queue-edit.mts';
import {QueueEditFailure} from './types.mts';
import type {QueueEditIntent, QueueEditStatus} from './types.mts';

export async function inputQueueEditStatus(database: Database, intent: QueueEditIntent): Promise<QueueEditStatus> {
  let identity: ReturnType<QueueEditIntent['identity']>;
  try {identity = intent.identity();} catch (cause) {if (!(cause instanceof SqlImmediateFailure)) throw cause; throw new QueueEditFailure('Storage', cause);}
  const owner = database.owner; if (!owner) throw new QueueEditFailure('Storage', unmanaged(intent.requestId));
  try {
    let deferredConflict: SqlImmediateFailure | null = null, deferredDomain: QueueEditFailure | null = null;
    const result = await owner.inspectionGuard(async snapshot => {
    let fence = {epoch: snapshot.accepted.epoch, position: snapshot.materialized};
    if (intent.expectedEpoch !== null && intent.expectedEpoch !== fence.epoch) {
      deferredConflict = new SqlImmediateFailure('Conflict', diagnostic(intent.requestId, fence, 'queue-edit-status-epoch', 'data_epoch_changed'));
      return null;
    }
    try {return await database.raw.run<QueueEditStatus>(async connection => {
      const unconfirmed = (reason: string): QueueEditStatus => ({kind: 'unconfirmed', detail: diagnostic(intent.requestId, fence, 'queue-edit-status', reason)});
      if (connection.inTransaction) return unconfirmed('sql_transaction_open');
      fence = await receipts.statusFence(connection, intent.requestId, fence, snapshot.accepted.position);
      await receipts.checkCrossKind(connection, intent.requestId, fence, 'queue-edit-status');
      const receipt = await receipts.lookup(connection, identity, fence, 'queue-edit-status');
      if (receipt) {
        const queue = await frozen(connection, intent, fence);
        if (queue) return {kind: 'committed', queue, receipt};
        let removed: boolean;
        try {removed = await deleted(connection, intent.conversationId);} catch (cause) {throw receipts.storage(intent.requestId, fence, 'queue-edit-status', cause);}
        if (removed) return {kind: 'deleted', receipt, detail: diagnostic(intent.requestId, receipt.sqlFence, 'queue-edit-status', 'queue_edit_result_deleted')};
        throw new SqlImmediateFailure('Corrupt', diagnostic(intent.requestId, fence, 'queue-edit-status', 'queue_edit_business_receipt_missing'));
      }
      const state: EditState = {}; let legacy: boolean;
      try {legacy = await raw(inputQueue.readLegacyEditSql(connection, intent.conversationId, intent.requestId, intent.expectedRevision, intent.lowered()), intent, fence, 'queue-edit-status', state) !== null;}
      catch (cause) {if (state.control?.kind === 'domain') throw new QueueEditFailure('Domain', state.control.cause); throw cause;}
      if (snapshot.blocked) return unconfirmed('owner_blocked_receipt_unconfirmed');
      if (snapshot.closed) return unconfirmed('owner_closed_receipt_unconfirmed');
      if (legacy) return unconfirmed('legacy_queue_edit_receipt_without_sql_proof');
      if (snapshot.accepted.position > fence.position) return unconfirmed('pending_suffix_receipt_unconfirmed');
      return {kind: 'notFound'};
    }).catch(cause => {if (!(cause instanceof MutexPoisonedError)) throw cause; throw new SqlImmediateFailure('RecoveryRequired', diagnostic(intent.requestId, fence, 'queue-edit-status', 'sql_mutex_poisoned'));});}
    catch (cause) {
      if (cause instanceof SqlImmediateFailure && cause.kind === 'Conflict') {deferredConflict = cause; return null;}
      if (cause instanceof QueueEditFailure && cause.kind === 'Domain') {deferredDomain = cause; return null;}
      throw cause;
    }
    });
    if (deferredDomain !== null) throw deferredDomain;
    if (deferredConflict !== null) throw new QueueEditFailure('Storage', deferredConflict);
    return result!;
  } catch (cause) {if (cause instanceof QueueEditFailure) throw cause; if (cause instanceof DataRuntimeError) throw new QueueEditFailure('Storage', admissionError(intent.requestId, cause)); if (!(cause instanceof SqlImmediateFailure)) throw cause; throw new QueueEditFailure('Storage', cause);}
}
