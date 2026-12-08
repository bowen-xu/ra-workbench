import type {ReadFence} from '@research-assistant/data-runtime';
import type {Database} from '../database.mts';
import type {Connection} from '../../storage/connection.mts';
import {SqlImmediateFailure, diagnostic} from './types.mts';
import type {ReceiptIdentity, SqlImmediateReceipt} from './types.mts';
import {executeSql} from './kernel.mts';
import * as receipts from './receipts.mts';
import type {QueueScopeTargetObservation} from './queue-edit/authorization.mts';
import {resolutionIdentity, authorizeResolution} from './steering-handoff-finish.mts';
import type {FinishSteeringHandoff} from './steering-handoff-finish.mts';
export function identity(request: FinishSteeringHandoff): ReceiptIdentity {return resolutionIdentity(request, 'agent.steering.handoff.cancel', 'steering-handoff-cancel');}
export async function cancelUnregisteredSteeringHandoff(database: Database, request: FinishSteeringHandoff, observedTarget?: QueueScopeTargetObservation): Promise<SqlImmediateReceipt> {
  const id = identity(request); return executeSql(database, id.operationId, (tx, fence) => cancel(tx, fence, request, id, observedTarget));
}
async function cancel(tx: Connection, fence: ReadFence, request: FinishSteeringHandoff, id: ReceiptIdentity, observedTarget?: QueueScopeTargetObservation): Promise<SqlImmediateReceipt> {
  const operation = id.operationId; const intent = request.intent;
  const conflict = (reason: string) => new SqlImmediateFailure('Conflict', diagnostic(operation, fence, 'steering-handoff-cancel', reason));
  if (request.expectedEpoch !== fence.epoch || (intent.expectedEpoch !== null && intent.expectedEpoch !== request.expectedEpoch)) throw conflict('data_epoch_changed');
  await receipts.checkState(tx, operation, fence, 'steering-handoff-cancel'); await receipts.checkCrossKind(tx, operation, fence, 'steering-handoff-cancel');
  await authorizeResolution(tx, fence, request, operation, 'remove', 'steering-handoff-authorize', observedTarget);
  const prior = await receipts.lookup(tx, id, fence, 'steering-handoff-cancel'); if (prior) return prior;
  const original = intent.identity(); await receipts.checkCrossKind(tx, original.operationId, fence, 'steering-handoff-cancel');
  if (await receipts.lookup(tx, original, fence, 'steering-handoff-cancel')) throw conflict('handoff_already_registered');
  let saved; try {saved = await tx.get('select operation_id from agent_steering_handoffs where steering_input_id=?1 or operation_id=?2 limit 1', intent.steeringInputId, intent.operationId);}
  catch (cause) {throw receipts.storage(operation, fence, 'steering-handoff-cancel', cause);}
  if (saved) {
    if (saved.operation_id !== intent.operationId) throw conflict('handoff_identity_in_use');
    throw new SqlImmediateFailure('Corrupt', diagnostic(operation, fence, 'steering-handoff-cancel', 'handoff_receipt_mismatch'));
  }
  return receipts.insert(tx, id, fence);
}
