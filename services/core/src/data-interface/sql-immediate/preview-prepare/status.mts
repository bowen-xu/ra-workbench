import type {Database} from '../../database.mts';
import * as queue from '../../../agent/repository/input-queue/preview-prepare.mts';
import {diagnostic} from '../types.mts';
import {unmanaged} from '../kernel.mts';
import * as receipts from '../receipts.mts';
import {identity, prepareError, corrupt} from '../preview-prepare.mts';
import type {QueuePreviewPrepareStatus} from '../preview-prepare.mts';
export async function readQueuePreviewPrepareStatus(database: Database, command: queue.QueuePreviewPrepareIntent): Promise<QueuePreviewPrepareStatus> {
  const id = identity(command); const owner = database.owner; if (!owner) throw unmanaged(command.requestId);
  return owner.inspectionGuard(async snapshot => database.raw.run(async db => {
    let fence = {epoch: snapshot.accepted.epoch, position: snapshot.materialized};
    const uncertain = (reason: string): QueuePreviewPrepareStatus => ({kind: 'unconfirmed', detail: diagnostic(command.requestId, fence, 'queue-prepare-status', reason)});
    if (db.inTransaction) return uncertain('sql_transaction_open');
    fence = await receipts.statusFence(db, command.requestId, fence, snapshot.accepted.position);
    await receipts.checkCrossKind(db, command.requestId, fence, 'queue-prepare-status');
    const receipt = await receipts.lookup(db, id, fence, 'queue-prepare-status'); let saved;
    try {saved = await queue.readIn(db, command);} catch (cause) {throw prepareError(command, fence, 'queue-prepare-status', cause);}
    if (receipt) {
      if (saved.kind === 'Prepared') return {kind: 'committed', state: saved.value, receipt};
      throw corrupt(command, fence, 'queue-prepare-status', 'queue_prepare_business_receipt_missing');
    }
    if (snapshot.blocked) return uncertain('owner_blocked_receipt_unconfirmed');
    if (snapshot.closed) return uncertain('owner_closed_receipt_unconfirmed');
    if (saved.kind === 'Legacy') return uncertain('legacy_prepare_without_intent_proof');
    if (saved.kind === 'Prepared') return uncertain('prepare_business_receipt_without_sql_proof');
    return {kind: 'notFound'};
  }));
}
