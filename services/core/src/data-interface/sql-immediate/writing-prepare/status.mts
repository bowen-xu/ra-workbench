import type {Database} from '../../database.mts';
import {SqlImmediateFailure, diagnostic} from '../types.mts';
import {unmanaged} from '../kernel.mts';
import * as receipts from '../receipts.mts';
import {committedIn, recordIn} from '../writing-prepare.mts';
import {identity} from './types.mts';
import type {WritingPrepareIntent, WritingPrepareStatus} from './types.mts';
export async function writingPrepareStatus(database: Database, command: WritingPrepareIntent): Promise<WritingPrepareStatus> {
  const intent = identity(command); const owner = database.owner; if (!owner) throw unmanaged(command.operation());
  return owner.inspectionGuard(async snapshot => database.raw.run(async connection => {
    let fence = {epoch: snapshot.accepted.epoch, position: snapshot.materialized};
    const uncertain = (cause: string): WritingPrepareStatus => ({kind: 'unconfirmed', detail: diagnostic(command.operation(), fence, 'writing-prepare-status', cause)});
    if (connection.inTransaction) return uncertain('sql_transaction_open');
    fence = await receipts.statusFence(connection, command.operation(), fence, snapshot.accepted.position);
    await receipts.checkCrossKind(connection, command.operation(), fence, 'writing-prepare-status');
    const receipt = await receipts.lookup(connection, intent, fence, 'writing-prepare-status');
    if (receipt) {
      const fact = await committedIn(connection, command, fence);
      if (fact.kind === 'present') return {kind: 'committed', record: fact.record, receipt};
      return {kind: 'unconfirmed', detail: diagnostic(command.operation(), receipt.sqlFence, 'writing-prepare-status', 'writing_prepare_result_deleted')};
    }
    if (snapshot.accepted.position > fence.position) return uncertain('writing_prepare_pending_prefix_unconfirmed');
    if (snapshot.blocked) return uncertain('owner_blocked_receipt_unconfirmed');
    if (snapshot.closed) return uncertain('owner_closed_receipt_unconfirmed');
    if (await recordIn(connection, command, fence)) return uncertain('legacy_prepare_without_intent_proof');
    return {kind: 'notFound'};
  }));
}
