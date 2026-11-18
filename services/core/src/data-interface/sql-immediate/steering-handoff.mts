import {rustTrim} from '../value-functions.mts';
import {createHash} from 'node:crypto';
import {decodeJsonValue, encodeJsonValue, encodeCanonicalJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {type SteeringInput} from '@research-assistant/agent-core/steering';
import type {UserInput} from '@research-assistant/agent-core/user-input';
import {UserInputSerde} from '@research-assistant/agent-core/user-input';
import type {ConversationBinding} from '@research-assistant/agent-core/conversation';
import type {ReadFence} from '@research-assistant/data-runtime';
import type {Database} from '../database.mts';
import type {Connection} from '../../storage/connection.mts';
import * as inputQueue from '../../agent/repository/input-queue.mts';
import * as steering from '../../agent/repository/steering.mts';
import {SqlImmediateFailure, SqlImmediateDiagnostic, diagnostic} from './types.mts';
import type {ReceiptIdentity, SqlImmediateReceipt} from './types.mts';
import {executeSql, unmanaged} from './kernel.mts';
import * as receipts from './receipts.mts';
import {QueueEditIntent} from './queue-edit/types.mts';
import type {QueueEditScope} from './queue-edit/types.mts';
import {authorize} from './queue-edit/authorization.mts';
import {FinishSteeringHandoff} from './steering-handoff-finish.mts';
import {identity as cancellationIdentity} from './steering-handoff-cancel.mts';
import {identity as releaseIdentity} from './steering-handoff-release.mts';
export const FAMILY = 'agent.steering.handoff.prepare';
export type SteeringHandoffHistory = 'unconfirmed' | 'confirmed' | 'incompleteOrConflicting';
export class SteeringHandoffIntent {
  constructor(readonly operationId: string, readonly conversationId: string, readonly turnId: string, readonly steeringInputId: string,
    readonly queueInputId: string, readonly expectedRevision: bigint, readonly expectedEpoch: string | null, readonly scope: QueueEditScope,
    readonly queueIndex: number, readonly queuePaused: boolean, readonly inputPaused: boolean, readonly origin: ConversationBinding | null,
    readonly text: string, readonly userInput: readonly UserInput[] = []) {}
  input(): SteeringInput {return new SteeringInput({conversationId: this.conversationId, turnId: this.turnId}, this.steeringInputId, this.text, this.userInput, []);}
  wire(): JsonValue {
    return {operationId: this.operationId, conversationId: this.conversationId, turnId: this.turnId, steeringInputId: this.steeringInputId,
      queueInputId: this.queueInputId, expectedRevision: this.expectedRevision, expectedEpoch: this.expectedEpoch, scope: this.scope,
      queueIndex: BigInt(this.queueIndex), queuePaused: this.queuePaused, inputPaused: this.inputPaused, origin: this.origin,
      text: this.text, userInput: this.userInput.map(value => decodeJsonValue(UserInputSerde.encode(value)))};
  }
  encoded(): string {return Buffer.from(encodeJsonValue(this.wire())).toString();}
  static decode(raw: string): SteeringHandoffIntent {
    const value = decodeJsonValue(Buffer.from(raw));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid handoff');
    const names = ['operationId','conversationId','turnId','steeringInputId','queueInputId','expectedRevision','expectedEpoch','scope','queueIndex','queuePaused','inputPaused','origin','text','userInput'];
    if (Object.keys(value).some(name => !names.includes(name)) || names.filter(name => name !== 'userInput' && name !== 'expectedEpoch' && name !== 'origin').some(name => !(name in value))) throw new Error('invalid handoff fields');
    if (typeof value.expectedRevision !== 'bigint' || typeof value.queueIndex !== 'bigint' || value.queueIndex < 0n || value.queueIndex > 255n
      || typeof value.queuePaused !== 'boolean' || typeof value.inputPaused !== 'boolean' || typeof value.text !== 'string') throw new Error('invalid handoff types');
    const inputs = value.userInput ?? []; if (!Array.isArray(inputs)) throw new Error('invalid handoff inputs');
    return new SteeringHandoffIntent(value.operationId, value.conversationId, value.turnId, value.steeringInputId, value.queueInputId,
      value.expectedRevision, value.expectedEpoch ?? null, value.scope, Number(value.queueIndex), value.queuePaused, value.inputPaused,
      value.origin ?? null, value.text, inputs.map(input => UserInputSerde.decode(encodeJsonValue(input))));
  }
  identity(): ReceiptIdentity {
    const nil = '00000000-0000-0000-0000-000000000000'; const scope = this.scope;
    const validScope = scope.kind === 'context' || (scope.kind === 'manuscript' ? scope.manuscriptId !== nil
      : scope.kind === 'paper' ? !!rustTrim(scope.paperId) && Buffer.byteLength(scope.paperId) <= 256 && !scope.paperId.includes('\0') : scope.resourceId !== nil);
    let validInput = true; try {this.input().validate();} catch {validInput = false;}
    if (this.operationId === nil || this.queueInputId === nil || this.expectedEpoch === nil || this.expectedRevision >= 9007199254740991n || !validScope || !validInput) throw new SqlImmediateFailure('Invalid', SqlImmediateDiagnostic.forOperation(this.operationId, undefined, 'steering-handoff-validate', 'invalid_handoff_intent'));
    let bytes; try {bytes = encodeJsonValue([FAMILY, 1n, this.wire()]);}
    catch {throw new SqlImmediateFailure('Invalid', SqlImmediateDiagnostic.forOperation(this.operationId, undefined, 'steering-handoff-validate', 'handoff_encoding_failed'));}
    return {operationId: this.operationId, kind: FAMILY, version: 1, fingerprint: createHash('sha256').update(bytes).digest()};
  }
}
export interface SteeringHandoffPrepared {readonly intent: SteeringHandoffIntent; readonly receipt: SqlImmediateReceipt; readonly history: SteeringHandoffHistory;}
export function equalValue(left: unknown, right: unknown): boolean {return Buffer.from(encodeCanonicalJsonValue(left)).equals(Buffer.from(encodeCanonicalJsonValue(right)));}
export async function history(db: Connection, input: SteeringInput): Promise<SteeringHandoffHistory> {
  try {return await steering.consumption.isConsumed(db, input) ? 'confirmed' : 'unconfirmed';}
  catch (cause) {if (cause.kind === 'Invalid') return 'incompleteOrConflicting'; throw cause;}
}
export async function prepareSteeringHandoff(database: Database, intent: SteeringHandoffIntent): Promise<SqlImmediateReceipt> {
  const id = intent.identity(); return executeSql(database, id.operationId, (tx, fence) => register(tx, fence, intent, id));
}
export async function inspectSteeringHandoffs(database: Database, conversation: string, expectedEpoch: string | null): Promise<readonly [string, SteeringHandoffPrepared[]]> {
  const nil = '00000000-0000-0000-0000-000000000000';
  if (conversation === nil || expectedEpoch === nil) throw new SqlImmediateFailure('Invalid', SqlImmediateDiagnostic.forOperation(conversation, undefined, 'steering-handoff-status', 'invalid_handoff_scope'));
  const owner = database.owner; if (!owner) throw unmanaged(conversation);
  return owner.materializeGuard(async admission => database.raw.run(async db => {
    const fence = admission.fence();
    if (expectedEpoch !== null && expectedEpoch !== fence.epoch) throw new SqlImmediateFailure('Conflict', diagnostic(conversation, fence, 'steering-handoff-status', 'data_epoch_changed'));
    if (db.inTransaction) {admission.block(); throw new SqlImmediateFailure('RecoveryRequired', diagnostic(conversation, fence, 'steering-handoff-status', 'handoff_owner_unconfirmed'));}
    try {await receipts.checkState(db, conversation, fence, 'steering-handoff-status');} catch (cause) {if (cause.kind === 'Corrupt') admission.block(); throw cause;}
    let rows; try {rows = await db.all('select h.steering_input_id,h.queue_input_id,h.operation_id,h.epoch,h.intent_json,h.rowid as registered,i.turn_id,i.text,i.ordinal from agent_steering_handoffs h left join agent_steering_inputs i on i.input_id=h.steering_input_id where h.conversation_id=?1 order by h.rowid limit 65', conversation);}
    catch (cause) {throw receipts.storage(conversation, fence, 'steering-handoff-status', cause);}
    const corrupt = () => new SqlImmediateFailure('Corrupt', diagnostic(conversation, fence, 'steering-handoff-status', 'handoff_record_invalid'));
    const turnOrder = new Map<string, bigint>();
    const items: {turn: bigint; ordinal: bigint | null; registered: bigint; item: SteeringHandoffPrepared}[] = [];
    for (const row of rows) {
      if (items.length >= 64) throw new SqlImmediateFailure('Unavailable', diagnostic(conversation, fence, 'steering-handoff-status', 'handoff_page_limit_exceeded'));
      let intent; let id; try {intent = SteeringHandoffIntent.decode(row.intent_json); id = intent.identity();} catch {throw corrupt();}
      if (intent.conversationId !== conversation || intent.steeringInputId !== row.steering_input_id || intent.queueInputId !== row.queue_input_id
        || intent.operationId !== row.operation_id || row.epoch !== fence.epoch || intent.encoded() !== row.intent_json) throw corrupt();
      await receipts.checkCrossKind(db, intent.operationId, fence, 'steering-handoff-status');
      const receipt = await receipts.lookup(db, id, fence, 'steering-handoff-status'); if (!receipt) throw corrupt();
      let observed;
      try {observed = await history(db, intent.input());} catch {throw new SqlImmediateFailure('Unavailable', diagnostic(conversation, fence, 'steering-handoff-history', 'handoff_history_unavailable'));}
      let ordinal: bigint | null = null;
      if (row.turn_id === intent.turnId && row.text === intent.text && row.ordinal !== null && BigInt(row.ordinal) >= 0n) {
        try {const [resources] = await steering.resources.read(db, intent.steeringInputId); if (equalValue(resources, intent.userInput)) ordinal = BigInt(row.ordinal);}
        catch (cause) {if (cause.kind !== 'Invalid') throw new SqlImmediateFailure('Unavailable', diagnostic(conversation, fence, 'steering-handoff-status', 'handoff_admission_unavailable'));}
      }
      const registered = BigInt(row.registered); if (!turnOrder.has(intent.turnId)) turnOrder.set(intent.turnId, registered);
      items.push({turn: turnOrder.get(intent.turnId)!, ordinal, registered, item: {intent, receipt, history: observed}});
    }
    const compare = (left: bigint, right: bigint) => left < right ? -1 : left > right ? 1 : 0;
    items.sort((a,b) => compare(a.turn,b.turn) || Number(a.ordinal === null) - Number(b.ordinal === null)
      || compare(a.ordinal ?? a.registered,b.ordinal ?? b.registered) || compare(a.registered,b.registered));
    return [fence.epoch, items.map(item => item.item)] as const;
  }));
}
async function register(tx: Connection, fence: ReadFence, intent: SteeringHandoffIntent, id: ReceiptIdentity): Promise<SqlImmediateReceipt> {
  const operation = intent.operationId;
  const conflict = (reason: string) => new SqlImmediateFailure('Conflict', diagnostic(operation, fence, 'steering-handoff-prepare', reason));
  if (intent.expectedEpoch !== null && intent.expectedEpoch !== fence.epoch) throw conflict('data_epoch_changed');
  await receipts.checkState(tx, operation, fence, 'steering-handoff-prepare'); await receipts.checkCrossKind(tx, operation, fence, 'steering-handoff-prepare');
  try {await authorize(tx, new QueueEditIntent(intent.conversationId, operation, intent.expectedRevision, intent.expectedEpoch, intent.scope, {kind: 'remove', id: intent.queueInputId}));}
  catch (cause) {if (cause.kind === 'Sql') throw receipts.storage(operation, fence, 'steering-handoff-authorize', cause.original); throw conflict('handoff_scope_unavailable');}
  const request = new FinishSteeringHandoff(intent, fence.epoch); const cancellation = cancellationIdentity(request);
  await receipts.checkCrossKind(tx, cancellation.operationId, fence, 'steering-handoff-prepare');
  if (await receipts.lookup(tx, cancellation, fence, 'steering-handoff-prepare')) throw conflict('handoff_registration_canceled');
  let saved; try {saved = await tx.get('select epoch,intent_json from agent_steering_handoffs where steering_input_id=?1', intent.steeringInputId);}
  catch (cause) {throw receipts.storage(operation, fence, 'steering-handoff-read', cause);}
  let encoded; try {encoded = intent.encoded();} catch {throw conflict('handoff_encoding_failed');}
  const prior = await receipts.lookup(tx, id, fence, 'steering-handoff-prepare');
  if (saved && prior && saved.epoch === fence.epoch && saved.intent_json === encoded) return prior;
  if (!saved && prior) {
    if (await receipts.lookup(tx, request.identity(), fence, 'steering-handoff-prepare')) throw conflict('handoff_already_finished');
    if (await receipts.lookup(tx, releaseIdentity(request), fence, 'steering-handoff-prepare')) throw conflict('handoff_already_released');
    throw new SqlImmediateFailure('Corrupt', diagnostic(operation, fence, 'steering-handoff-prepare', 'handoff_receipt_mismatch'));
  }
  if (saved && (saved.epoch !== fence.epoch || saved.intent_json !== encoded)) throw conflict('handoff_identity_changed');
  if (saved || prior) throw new SqlImmediateFailure('Corrupt', diagnostic(operation, fence, 'steering-handoff-prepare', 'handoff_receipt_mismatch'));
  try {await steering.requireActive(tx, {conversationId: intent.conversationId, turnId: intent.turnId});}
  catch (cause) {if (cause.kind === 'Unavailable') throw new SqlImmediateFailure('Unavailable', diagnostic(operation, fence, 'steering-handoff-turn', 'handoff_turn_storage_unavailable')); throw conflict('handoff_turn_unavailable');}
  let queue; try {queue = await inputQueue.loadSql(tx, intent.conversationId);} catch (cause) {throw queueFailure(operation, fence, 'queue', cause, 'handoff_queue_unavailable');}
  const input = queue.inputs()[intent.queueIndex];
  const matching = input && input.id === intent.queueInputId && input.text === intent.text && equalValue(input.userInput, intent.userInput) && equalValue(input.origin, intent.origin);
  if (queue.revision() !== intent.expectedRevision || queue.preparing() !== null || !matching || queue.paused() !== intent.queuePaused || queue.inputPaused(intent.queueInputId) !== intent.inputPaused) throw conflict('handoff_queue_changed');
  let already; try {already = (await tx.get('select exists(select 1 from agent_steering_handoffs where conversation_id=?1 and queue_input_id=?2) as present', intent.conversationId, intent.queueInputId))?.present === 1;}
  catch (cause) {throw receipts.storage(operation, fence, 'steering-handoff-read', cause);}
  if (already) throw conflict('handoff_queue_already_owned');
  try {await tx.run('insert into agent_steering_handoffs(steering_input_id,conversation_id,queue_input_id,operation_id,epoch,intent_json) values(?1,?2,?3,?4,?5,?6)', intent.steeringInputId, intent.conversationId, intent.queueInputId, operation, fence.epoch, encoded);}
  catch (cause) {throw receipts.storage(operation, fence, 'steering-handoff-insert', cause);}
  return receipts.insert(tx, id, fence);
}
/** Original shared repository error mapping, retaining each phase's safe reason. */
export function queueFailure(operation: string, fence: ReadFence, phase: 'queue' | 'receipt' | 'remove' | 'pause', cause: unknown, other: string): SqlImmediateFailure {
  if (cause.kind === 'Sql') return receipts.storage(operation, fence, `steering-handoff-${phase}`, cause.original);
  const suffix = phase === 'receipt' ? 'receipt' : 'state';
  const kind = cause.original.kind;
  if (kind === 'Corrupt') return new SqlImmediateFailure('Corrupt', diagnostic(operation, fence, `steering-handoff-${phase}`, `handoff_queue_${suffix}_corrupt`));
  if (kind === 'Storage') return new SqlImmediateFailure('Unavailable', diagnostic(operation, fence, `steering-handoff-${phase}`, phase === 'receipt' ? 'handoff_queue_receipt_unavailable' : 'handoff_queue_storage_unavailable'));
  return new SqlImmediateFailure('Conflict', diagnostic(operation, fence, `steering-handoff-${phase}`, other));
}
