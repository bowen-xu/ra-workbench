import {MutexPoisonedError} from '../../storage/synchronization.mts';
import {DataRuntimeError, type ReadFence} from '@research-assistant/data-runtime';
import type {Database} from '../database.mts';
import {inspect, WritingStartError} from '../../agent/repository/writing-start-inspection.mts';
import type {Fact, Intent} from '../../agent/repository/writing-start-inspection.mts';
import {SqlImmediateDiagnostic, SqlImmediateFailure} from './types.mts';
import {statusFence} from './receipts.mts';
export type WritingStartInspection = {readonly kind: 'confirmed'; readonly fact: Fact} | {readonly kind: 'unconfirmed'; readonly detail: SqlImmediateDiagnostic};
export async function inspectWritingStart(database: Database, intent: Intent): Promise<WritingStartInspection> {
  const uncertain = (fence: ReadFence | undefined, cause: string): WritingStartInspection => ({kind: 'unconfirmed', detail: SqlImmediateDiagnostic.forOperation(intent.requestId, fence, 'writing-start-status', cause)});
  const owner = database.owner; if (!owner) return uncertain(undefined, 'writing_start_owner_unmanaged');
  try {return await owner.inspectionGuard(async (snapshot): Promise<WritingStartInspection> => {
    const cached = {epoch: snapshot.accepted.epoch, position: snapshot.materialized};
    const sql = await database.raw.acquire().catch(cause => {if (!(cause instanceof MutexPoisonedError)) throw cause; return null;});
    if (sql === null) return uncertain(cached, 'sql_mutex_poisoned');
    try {
      const connection = sql.value;
      if (connection.inTransaction) return uncertain(cached, 'sql_transaction_open');
      let fence: ReadFence;
      try {fence = await statusFence(connection, intent.requestId, cached, snapshot.accepted.position);}
      catch (cause) {if (!(cause instanceof SqlImmediateFailure)) throw cause; const detail = cause.diagnostic(); return detail ? {kind: 'unconfirmed', detail} : uncertain(cached, 'writing_start_fence_unconfirmed');}
      try {
        const fact = await inspect(connection, intent);
        if (snapshot.accepted.position > fence.position && fact.kind !== 'Started') return uncertain(fence, 'writing_start_pending_history_unconfirmed');
        if (fact.kind === 'Missing' && snapshot.blocked) return uncertain(fence, 'owner_blocked_receipt_unconfirmed');
        if (fact.kind === 'Missing' && snapshot.closed) return uncertain(fence, 'owner_closed_receipt_unconfirmed');
        return {kind: 'confirmed', fact};
      } catch (cause) {
        if (!(cause instanceof WritingStartError)) throw cause;
        const detail = SqlImmediateDiagnostic.forOperation(intent.requestId, fence, 'writing-start-status', cause.safe_cause);
        if (cause.sql !== null) detail.sqlite(cause.sql);
        return {kind: 'unconfirmed', detail};
      }
    } finally {sql.release();}
  });} catch (cause) {if (!(cause instanceof DataRuntimeError)) throw cause; return uncertain(undefined, 'writing_start_owner_unavailable');}
}
