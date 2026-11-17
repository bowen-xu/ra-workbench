import type {Database} from '../../database.mts';
import {SqlImmediateFailure, diagnostic} from '../types.mts';
import {unmanaged} from '../kernel.mts';
import * as receipts from '../receipts.mts';
import {business, frozenScope, cancelError} from '../preview-cancel.mts';
import {checkPrepareProof} from './compact.mts';
import {identity} from './types.mts';
import type {CancelPreviewIntent, QueuePreviewCancelStatus} from './types.mts';
export async function queuePreviewCancelStatus(database: Database, command: CancelPreviewIntent): Promise<QueuePreviewCancelStatus> {
  const id = identity(command); const owner = database.owner; if (!owner) throw unmanaged(command.requestId);
  return owner.inspectionGuard(async snapshot => database.raw.run(async db => {
    let fence = {epoch: snapshot.accepted.epoch, position: snapshot.materialized};
    const uncertain = (reason: string): QueuePreviewCancelStatus => ({kind: 'unconfirmed', detail: diagnostic(command.requestId, fence, 'queue-cancel-status', reason)});
    if (db.inTransaction) return uncertain('sql_transaction_open');
    fence = await receipts.statusFence(db, command.requestId, fence, snapshot.accepted.position);
    await receipts.checkCrossKind(db, command.requestId, fence, 'queue-cancel-status');
    const receipt = await receipts.lookup(db, id, fence, 'queue-cancel-status'); let saved;
    try {saved = await business(db, command);} catch (cause) {throw cancelError(command, fence, 'queue-cancel-status', cause);}
    if (saved) {
      await checkPrepareProof(db, command, fence); let scoped;
      try {scoped = await frozenScope(db, command);} catch (cause) {throw cancelError(command, fence, 'queue-cancel-status', cause);}
      if (!scoped) throw new SqlImmediateFailure('Corrupt', diagnostic(command.requestId, fence, 'queue-cancel-status', 'queue_cancel_frozen_scope_missing'));
    }
    if (receipt) {if (saved) return {kind: 'committed', queue: saved, receipt}; throw new SqlImmediateFailure('Corrupt', diagnostic(command.requestId, fence, 'queue-cancel-status', 'queue_cancel_business_receipt_missing'));}
    if (snapshot.blocked) return uncertain('owner_blocked_receipt_unconfirmed');
    if (snapshot.closed) return uncertain('owner_closed_receipt_unconfirmed');
    if (saved) return uncertain('legacy_cancel_receipt_without_sql_proof');
    return {kind: 'notFound'};
  }));
}
