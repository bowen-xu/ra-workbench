import type {ReadFence} from '@research-assistant/data-runtime';
import type {Database} from '../database.mts';
import type {Connection} from '../../storage/connection.mts';
import {SteeringError} from '@research-assistant/agent-core/steering';
import * as steering from '../../agent/repository/steering.mts';
import * as inputQueue from '../../agent/repository/input-queue.mts';
import {SqlImmediateFailure, diagnostic} from './types.mts';
import type {ReceiptIdentity, SqlImmediateReceipt} from './types.mts';
import {executeSql} from './kernel.mts';
import * as receipts from './receipts.mts';
import {history, equalValue, queueFailure} from './steering-handoff.mts';
import type {QueueScopeTargetObservation} from './queue-edit/authorization.mts';
import {resolutionIdentity, authorizeResolution} from './steering-handoff-finish.mts';
import type {FinishSteeringHandoff} from './steering-handoff-finish.mts';
export function identity(request: FinishSteeringHandoff): ReceiptIdentity {return resolutionIdentity(request, 'agent.steering.handoff.release', 'steering-handoff-release');}
export async function releaseSteeringHandoff(database: Database, request: FinishSteeringHandoff, observedTarget?: QueueScopeTargetObservation): Promise<SqlImmediateReceipt> {
  const id = identity(request); return executeSql(database, id.operationId, (tx, fence) => release(tx, fence, request, id, observedTarget));
}
async function release(tx: Connection, fence: ReadFence, request: FinishSteeringHandoff, id: ReceiptIdentity, observedTarget?: QueueScopeTargetObservation): Promise<SqlImmediateReceipt> {
  const operation = id.operationId; const intent = request.intent;
  const conflict = (reason: string) => new SqlImmediateFailure('Conflict', diagnostic(operation, fence, 'steering-handoff-release', reason));
  if (request.expectedEpoch !== fence.epoch) throw conflict('data_epoch_changed');
  await receipts.checkState(tx, operation, fence, 'steering-handoff-release'); await receipts.checkCrossKind(tx, operation, fence, 'steering-handoff-release');
  await authorizeResolution(tx, fence, request, operation, 'pause', 'steering-handoff-authorize', observedTarget);
  const prior = await receipts.lookup(tx, id, fence, 'steering-handoff-release'); if (prior) return prior;
  const original = intent.identity(); await receipts.checkCrossKind(tx, original.operationId, fence, 'steering-handoff-release');
  if (!await receipts.lookup(tx, original, fence, 'steering-handoff-release')) throw conflict('handoff_prepare_unconfirmed');
  let saved; try {saved = await tx.get('select epoch,intent_json from agent_steering_handoffs where steering_input_id=?1', intent.steeringInputId);}
  catch (cause) {throw receipts.storage(operation, fence, 'steering-handoff-release', cause);}
  let encoded; try {encoded = intent.encoded();} catch {throw conflict('handoff_encoding_failed');}
  if (!saved || saved.epoch !== fence.epoch || saved.intent_json !== encoded) throw conflict('handoff_identity_changed');
  const scope = {conversation_id: intent.conversationId, turn_id: intent.turnId};
  try {await steering.requireTerminal(tx, scope);} catch (cause) {
    if (cause instanceof SteeringError && cause.code === 'Unavailable') throw new SqlImmediateFailure('Unavailable', diagnostic(operation, fence, 'steering-handoff-turn', 'handoff_turn_unavailable'));
    throw conflict('handoff_turn_not_terminal');
  }
  let observed; try {observed = await history(tx, intent.input());} catch {throw new SqlImmediateFailure('Unavailable', diagnostic(operation, fence, 'steering-handoff-history', 'handoff_history_unavailable'));}
  if (observed !== 'unconfirmed') throw conflict('handoff_history_not_absent');
  let pending; try {pending = await tx.get('select turn_id,text from agent_steering_inputs where input_id=?1', intent.steeringInputId);}
  catch (cause) {throw receipts.storage(operation, fence, 'steering-handoff-admission', cause);}
  if (pending) {
    if (pending.turn_id !== intent.turnId || pending.text !== intent.text) throw conflict('handoff_admission_changed');
    let resources; try {resources = await steering.resources.read(tx, intent.steeringInputId);}
    catch (cause) {if (cause instanceof SteeringError && cause.code === 'Invalid') throw conflict('handoff_admission_invalid'); throw new SqlImmediateFailure('Unavailable', diagnostic(operation, fence, 'steering-handoff-admission', 'handoff_admission_unavailable'));}
    if (!equalValue(resources[0], intent.userInput)) throw conflict('handoff_admission_changed');
    let removed; try {removed = await tx.run('delete from agent_steering_inputs where input_id=?1 and turn_id=?2', intent.steeringInputId, intent.turnId);}
    catch (cause) {throw receipts.storage(operation, fence, 'steering-handoff-admission', cause);}
    if (removed.changes !== 1) throw conflict('handoff_admission_changed');
  }
  let queue; try {queue = await inputQueue.loadSql(tx, intent.conversationId);} catch (cause) {throw queueFailure(operation, fence, 'queue', cause, 'handoff_queue_unavailable');}
  if (queue.preparing() !== null || !queue.inputs().some(entry => entry.id === intent.queueInputId && entry.text === intent.text
    && equalValue(entry.userInput, intent.userInput) && equalValue(entry.origin, intent.origin))) throw conflict('handoff_queue_changed');
  let existing; try {existing = await inputQueue.readEditReceiptSql(tx, intent.conversationId, operation);} catch (cause) {throw queueFailure(operation, fence, 'receipt', cause, 'handoff_operation_already_used');}
  if (existing) throw conflict('handoff_operation_already_used');
  if (!queue.paused()) {
    try {await inputQueue.applyInTxSql(tx, intent.conversationId, operation, queue.revision(), {kind: 'pause'}, async () => {});}
    catch (cause) {throw queueFailure(operation, fence, 'pause', cause, 'handoff_queue_changed');}
  }
  let removed; try {removed = await tx.run('delete from agent_steering_handoffs where steering_input_id=?1', intent.steeringInputId);}
  catch (cause) {throw receipts.storage(operation, fence, 'steering-handoff-release', cause);}
  if (removed.changes !== 1) throw new SqlImmediateFailure('Corrupt', diagnostic(operation, fence, 'steering-handoff-release', 'handoff_removal_unconfirmed'));
  return receipts.insert(tx, id, fence);
}
