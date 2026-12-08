import {createHash} from 'node:crypto';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import type {ReadFence} from '@research-assistant/data-runtime';
import type {Database} from '../database.mts';
import type {Connection} from '../../storage/connection.mts';
import {SteeringError} from '@research-assistant/agent-core/steering';
import {SqlRepositoryError} from '../../agent/repository/sql-error.mts';
import * as steering from '../../agent/repository/steering.mts';
import * as inputQueue from '../../agent/repository/input-queue.mts';
import {SqlImmediateFailure, SqlImmediateDiagnostic, diagnostic} from './types.mts';
import type {ReceiptIdentity, SqlImmediateReceipt} from './types.mts';
import {executeSql} from './kernel.mts';
import * as receipts from './receipts.mts';
import {QueueEditIntent} from './queue-edit/types.mts';
import {authorize, type QueueScopeTargetObservation} from './queue-edit/authorization.mts';
import {SteeringHandoffIntent, SteeringHandoffIntentSerde, history, equalValue, queueFailure} from './steering-handoff.mts';
import {identity as releaseIdentity} from './steering-handoff-release.mts';
import {identity as cancelIdentity} from './steering-handoff-cancel.mts';
export const FINISH_FAMILY = 'agent.steering.handoff.finish';
export class FinishSteeringHandoff {
  constructor(readonly intent: SteeringHandoffIntent, readonly expectedEpoch: string) {}
  operationId(): string {return this.identity().operationId;}
  releaseOperationId(): string {return releaseIdentity(this).operationId;}
  cancelOperationId(): string {return cancelIdentity(this).operationId;}
  wire() {return {intent: this.intent.wire(), expectedEpoch: this.expectedEpoch};}
  identity(): ReceiptIdentity {return resolutionIdentity(this, FINISH_FAMILY, 'steering-handoff-finish');}
}
export const FinishSteeringHandoffSerde = defineSerde<FinishSteeringHandoff>({
  kind: 'transform', shape: {kind: 'struct', denyUnknown: true, fields: {
    // Lazy lookup preserves the existing handoff/finish module cycle.
    intent: {shape: {kind: 'ref', resolve: () => SteeringHandoffIntentSerde.shape}},
    expectedEpoch: {shape: {kind: 'uuid'}},
  }}, decode(value) {
    const fields = value as {intent: SteeringHandoffIntent; expectedEpoch: string};
    return new FinishSteeringHandoff(fields.intent, fields.expectedEpoch);
  }, encode: value => value,
});
export function resolutionIdentity(request: FinishSteeringHandoff, family: string, phase: string): ReceiptIdentity {
  request.intent.identity();
  if (request.expectedEpoch === '00000000-0000-0000-0000-000000000000') throw new SqlImmediateFailure('Invalid', SqlImmediateDiagnostic.forOperation(request.intent.operationId, undefined, phase, 'invalid_handoff_epoch'));
  const id = createHash('sha256').update(family).update(Buffer.from(request.intent.operationId.replaceAll('-', ''), 'hex')).digest().subarray(0,16);
  id[6] = (id.readUInt8(6) & 0x0f) | 0x80; id[8] = (id.readUInt8(8) & 0x3f) | 0x80;
  const hex = id.toString('hex'); const operationId = `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
  let bytes; try {bytes = encodeJsonValue([family, 1n, request.wire()]);}
  catch {throw new SqlImmediateFailure('Invalid', SqlImmediateDiagnostic.forOperation(request.intent.operationId, undefined, phase, 'handoff_encoding_failed'));}
  return {operationId, kind: family, version: 1, fingerprint: createHash('sha256').update(bytes).digest()};
}
export async function authorizeResolution(tx: Connection, fence: ReadFence, request: FinishSteeringHandoff, operation: string,
  edit: 'pause' | 'remove', phase: string, observedTarget?: QueueScopeTargetObservation): Promise<void> {
  const intent = request.intent;
  try {await authorize(tx, new QueueEditIntent(intent.conversationId, operation, intent.expectedRevision, request.expectedEpoch, intent.scope,
    edit === 'remove' ? {kind: 'remove', id: intent.queueInputId} : {kind: 'pause'}), observedTarget);}
  catch (cause) {
    if (!(cause instanceof SqlRepositoryError)) throw cause;
    if (cause.kind === 'Sql') throw receipts.storage(operation, fence, phase, cause.original);
    throw new SqlImmediateFailure('Conflict', diagnostic(operation, fence, phase, 'handoff_scope_unavailable'));
  }
}
export async function finishSteeringHandoff(database: Database, request: FinishSteeringHandoff, observedTarget?: QueueScopeTargetObservation): Promise<SqlImmediateReceipt> {
  const id = request.identity(); return executeSql(database, id.operationId, (tx, fence) => finish(tx, fence, request, id, observedTarget));
}
async function finish(tx: Connection, fence: ReadFence, request: FinishSteeringHandoff, id: ReceiptIdentity, observedTarget?: QueueScopeTargetObservation): Promise<SqlImmediateReceipt> {
  const operation = id.operationId; const intent = request.intent;
  const conflict = (reason: string) => new SqlImmediateFailure('Conflict', diagnostic(operation, fence, 'steering-handoff-finish', reason));
  if (request.expectedEpoch !== fence.epoch) throw conflict('data_epoch_changed');
  await receipts.checkState(tx, operation, fence, 'steering-handoff-finish'); await receipts.checkCrossKind(tx, operation, fence, 'steering-handoff-finish');
  await authorizeResolution(tx, fence, request, operation, 'remove', 'steering-handoff-authorize', observedTarget);
  const prior = await receipts.lookup(tx, id, fence, 'steering-handoff-finish'); if (prior) return prior;
  const original = intent.identity(); await receipts.checkCrossKind(tx, original.operationId, fence, 'steering-handoff-finish');
  if (!await receipts.lookup(tx, original, fence, 'steering-handoff-finish')) throw conflict('handoff_prepare_unconfirmed');
  let saved; try {saved = await tx.get('select epoch,intent_json from agent_steering_handoffs where steering_input_id=?1', intent.steeringInputId);}
  catch (cause) {throw receipts.storage(operation, fence, 'steering-handoff-finish', cause);}
  let encoded; try {encoded = intent.encoded();} catch {throw conflict('handoff_encoding_failed');}
  if (!saved || saved.epoch !== fence.epoch || saved.intent_json !== encoded) throw conflict('handoff_identity_changed');
  let observed; try {observed = await history(tx, intent.input());} catch {throw new SqlImmediateFailure('Unavailable', diagnostic(operation, fence, 'steering-handoff-history', 'handoff_history_unavailable'));}
  if (observed !== 'confirmed') throw conflict('handoff_history_unconfirmed');
  let admitted; try {admitted = await tx.get('select turn_id,text from agent_steering_inputs where input_id=?1', intent.steeringInputId);}
  catch (cause) {throw receipts.storage(operation, fence, 'steering-handoff-admission', cause);}
  if (!admitted || admitted.turn_id !== intent.turnId || admitted.text !== intent.text) throw conflict('handoff_admission_changed');
  let resources;
  try {resources = await steering.resources.read(tx, intent.steeringInputId);}
  catch (cause) {if (cause instanceof SteeringError && cause.code === 'Invalid') throw conflict('handoff_admission_invalid'); throw new SqlImmediateFailure('Unavailable', diagnostic(operation, fence, 'steering-handoff-admission', 'handoff_admission_unavailable'));}
  if (!equalValue(resources[0], intent.userInput)) throw conflict('handoff_admission_changed');
  let queue; try {queue = await inputQueue.loadSql(tx, intent.conversationId);} catch (cause) {throw queueFailure(operation, fence, 'queue', cause, 'handoff_queue_unavailable');}
  if (queue.preparing() !== null || !queue.inputs().some(entry => entry.id === intent.queueInputId && entry.text === intent.text
    && equalValue(entry.userInput, intent.userInput) && equalValue(entry.origin, intent.origin))) throw conflict('handoff_queue_changed');
  let existing; try {existing = await inputQueue.readEditReceiptSql(tx, intent.conversationId, operation);} catch (cause) {throw queueFailure(operation, fence, 'receipt', cause, 'handoff_operation_already_used');}
  if (existing) throw conflict('handoff_operation_already_used');
  try {await inputQueue.applyHandoffRemovalInTxSql(tx, intent.conversationId, operation, queue.revision(), intent.queueInputId);}
  catch (cause) {throw queueFailure(operation, fence, 'remove', cause, 'handoff_queue_changed');}
  let removed; try {removed = await tx.run('delete from agent_steering_handoffs where steering_input_id=?1', intent.steeringInputId);}
  catch (cause) {throw receipts.storage(operation, fence, 'steering-handoff-finish', cause);}
  if (removed.changes !== 1) throw new SqlImmediateFailure('Corrupt', diagnostic(operation, fence, 'steering-handoff-finish', 'handoff_removal_unconfirmed'));
  return receipts.insert(tx, id, fence);
}
