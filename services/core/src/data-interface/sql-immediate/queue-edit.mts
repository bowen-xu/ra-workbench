import {CatalogError} from '@research-assistant/agent-core/conversation';
import type {InputQueue} from '@research-assistant/agent-core/input-queue';
import type {ReadFence} from '@research-assistant/data-runtime';
import type {Connection} from '../../storage/connection.mts';
import type {Database} from '../database.mts';
import * as inputQueue from '../../agent/repository/input-queue.mts';
import {SqlRepositoryError} from '../../agent/repository/sql-error.mts';
import {QueueStorageError} from '../../agent/repository/input-queue/error.mts';
import {SqlImmediateFailure, diagnostic} from './types.mts';
import type {ReceiptIdentity, SqlImmediateReceipt} from './types.mts';
import {executeSql} from './kernel.mts';
import {currentSqlFault} from './testing-faults.mts';
import * as receipts from './receipts.mts';
import {authorize, type QueueScopeTargetObservation} from './queue-edit/authorization.mts';
import {QueueEditFailure} from './queue-edit/types.mts';
import type {QueueEditIntent, QueueEditOutcome} from './queue-edit/types.mts';
export * from './queue-edit/types.mts';
export type {QueueScopeTargetObservation};
export {inputQueueEditStatus} from './queue-edit/status.mts';
export interface EditState {queue?: InputQueue; control?: {kind: 'domain'; cause: unknown} | {kind: 'legacy'; queue: InputQueue};}
function signal(state: EditState, control: NonNullable<EditState['control']>): SqlImmediateFailure {
  state.control = control; return new SqlImmediateFailure('Domain', new CatalogError('InvalidInput'));
}
export async function raw<Value>(result: Promise<Value>, intent: QueueEditIntent, fence: ReadFence, phase: string, state: EditState): Promise<Value> {
  try {return await result;} catch (error) {
    if (!(error instanceof SqlRepositoryError)) throw error;
    if (error.kind === 'Sql') throw receipts.storage(intent.requestId, fence, phase, error.original);
    const domain = error.original;
    if (!(domain instanceof QueueStorageError)) throw domain;
    const kind = domain.kind;
    if (kind === 'Corrupt') throw new SqlImmediateFailure('Corrupt', diagnostic(intent.requestId, fence, phase, 'queue_edit_state_corrupt'));
    if (kind === 'Storage') throw new SqlImmediateFailure('Unavailable', diagnostic(intent.requestId, fence, phase, 'queue_edit_storage_unavailable'));
    throw signal(state, {kind: 'domain', cause: domain});
  }
}
export async function deleted(database: Connection, conversation: string): Promise<boolean> {
  const row = await database.get('select exists(select 1 from agent_conversation_deletions where conversation_id=?1) and not exists(select 1 from agent_conversations where id=?1) as deleted', conversation);
  return row?.deleted === 1;
}
export async function frozen(database: Connection, intent: QueueEditIntent, fence: ReadFence): Promise<InputQueue | null> {
  try {return await inputQueue.readFrozenEditSql(database, intent.conversationId, intent.requestId, intent.expectedRevision, intent.lowered());}
  catch (cause) {
    if (!(cause instanceof SqlRepositoryError)) throw cause;
    if (cause.kind === 'Sql') throw receipts.storage(intent.requestId, fence, 'queue-edit-replay', cause.original);
    if (!(cause.original instanceof QueueStorageError)) throw cause.original;
    throw new SqlImmediateFailure('Corrupt', diagnostic(intent.requestId, fence, 'queue-edit-replay', 'queue_edit_frozen_receipt_invalid'));
  }
}
export async function register(transaction: Connection, intent: QueueEditIntent, identity: ReceiptIdentity, fence: ReadFence, state: EditState, observedTarget?: QueueScopeTargetObservation): Promise<SqlImmediateReceipt> {
  if (intent.expectedEpoch !== null && intent.expectedEpoch !== fence.epoch) throw new SqlImmediateFailure('Conflict', diagnostic(intent.requestId, fence, 'queue-edit-epoch', 'data_epoch_changed'));
  await receipts.checkState(transaction, intent.requestId, fence, 'queue-edit');
  await receipts.checkCrossKind(transaction, intent.requestId, fence, 'queue-edit');
  const receipt = await receipts.lookup(transaction, identity, fence, 'queue-edit');
  await raw(authorize(transaction, intent, observedTarget), intent, fence, 'queue-edit-authorize', state);
  if (receipt) {
    const queue = await frozen(transaction, intent, fence);
    if (!queue) throw new SqlImmediateFailure('Corrupt', diagnostic(intent.requestId, fence, 'queue-edit-replay', 'queue_edit_business_receipt_missing'));
    state.queue = queue;
    return receipt;
  }
  const legacy = await raw(inputQueue.readEditReceiptSql(transaction, intent.conversationId, intent.requestId), intent, fence, 'queue-edit-legacy', state);
  const queue = await raw(inputQueue.applyInTxSql(transaction, intent.conversationId, intent.requestId, intent.expectedRevision, intent.lowered(), async () => {}), intent, fence, 'queue-edit-mutation', state);
  if (legacy !== null) throw signal(state, {kind: 'legacy', queue});
  state.queue = queue; return receipts.insert(transaction, identity, fence);
}
export async function editInputQueue(database: Database, intent: QueueEditIntent, observedTarget?: QueueScopeTargetObservation): Promise<QueueEditOutcome> {
  let identity: ReceiptIdentity;
  try {identity = intent.identity();} catch (cause) {if (!(cause instanceof SqlImmediateFailure)) throw cause; throw new QueueEditFailure('Storage', cause);}
  const state: EditState = {};
  try {
    const receipt = await executeSql(database, intent.requestId, async (transaction, fence) => {
      try {return await register(transaction, intent, identity, fence, state, observedTarget);}
      catch (cause) {
        // Original cfg(test) rollback fault proves that control results cannot mask failed cleanup.
        if (state.control && currentSqlFault().kind === 'rollback') await transaction.exec('rollback');
        throw cause;
      }
    });
    if (!state.queue) throw new Error('successful edit transaction sets its queue');
    return {kind: 'committed', queue: state.queue, receipt};
  } catch (cause) {
    if (cause instanceof SqlImmediateFailure && cause.kind === 'Domain'
      && cause.reason instanceof CatalogError && cause.reason.code === 'InvalidInput') {
      if (state.control?.kind === 'domain') throw new QueueEditFailure('Domain', state.control.cause);
      if (state.control?.kind === 'legacy') return {kind: 'legacyReplay', queue: state.control.queue};
    }
    if (!(cause instanceof SqlImmediateFailure)) throw cause;
    throw new QueueEditFailure('Storage', cause);
  }
}
