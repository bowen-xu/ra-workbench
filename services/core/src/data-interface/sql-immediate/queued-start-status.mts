import type {ReadFence} from '@research-assistant/data-runtime';
import type {Database} from '../database.mts';
import {inspect} from '../../agent/repository/input-queue/start-inspection.mts';
import type {Fact, QueueStartIntent} from '../../agent/repository/input-queue/start-inspection.mts';
import {SqlImmediateDiagnostic, SqlImmediateFailure} from './types.mts';
import {statusFence} from './receipts.mts';
export type QueueStartInspection = {readonly kind: 'confirmed'; readonly fact: Fact} | {readonly kind: 'unconfirmed'; readonly detail: SqlImmediateDiagnostic};
export async function inspectQueueStart(database: Database, intent: QueueStartIntent): Promise<QueueStartInspection> {
  const uncertain = (fence: ReadFence | undefined, cause: string): QueueStartInspection => ({kind: 'unconfirmed', detail: SqlImmediateDiagnostic.forOperation(intent.requestId, fence, 'queue-start-status', cause)});
  const owner = database.owner; if (!owner) return uncertain(undefined, 'queue_start_owner_unmanaged');
  try {return await owner.inspectionGuard(async snapshot => {
    const cached = {epoch: snapshot.accepted.epoch, position: snapshot.materialized};
    let sql;
    try {sql = await database.raw.acquire();} catch {return uncertain(cached, 'sql_mutex_poisoned');}
    try {
      const connection = sql.value;
      if (connection.inTransaction) return uncertain(cached, 'sql_transaction_open');
      let fence: ReadFence;
      try {fence = await statusFence(connection, intent.requestId, cached, snapshot.accepted.position);}
      catch (cause) {const detail = cause instanceof SqlImmediateFailure ? cause.diagnostic() : undefined; return detail ? {kind: 'unconfirmed', detail} : uncertain(cached, 'queue_start_fence_unconfirmed');}
      try {
        const fact = await inspect(connection, intent, fence);
        if (snapshot.accepted.position > fence.position && fact.kind !== 'started') return uncertain(fence, 'queue_start_pending_history_unconfirmed');
        if (fact.kind === 'missing' && snapshot.blocked) return uncertain(fence, 'owner_blocked_receipt_unconfirmed');
        if (fact.kind === 'missing' && snapshot.closed) return uncertain(fence, 'owner_closed_receipt_unconfirmed');
        return {kind: 'confirmed', fact};
      } catch (cause) {
        const detail = SqlImmediateDiagnostic.forOperation(intent.requestId, fence, 'queue-start-status', cause.safeCause);
        if (cause.sql) detail.sqlite(cause.sql);
        return {kind: 'unconfirmed', detail};
      }
    } finally {sql.release();}
  });} catch {return uncertain(undefined, 'queue_start_owner_unavailable');}
}
