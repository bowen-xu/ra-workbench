import {rustTrim} from '../value-functions.mts';
import {isJsonObject} from '@research-assistant/agent-core/primitives';
import {UserInputSerde} from '@research-assistant/workbench-backend-sdk/agent-shapes';
import {SubmissionError} from '@research-assistant/agent-core/submission';
import {createHash} from 'node:crypto';
import {decodeJsonValue, encodeCanonicalJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {CatalogError} from '@research-assistant/agent-core/conversation';
import type {ModelIdentity} from '@research-assistant/agent-core/protocol';
import type {ReadFence} from '@research-assistant/data-runtime';
import type {Connection} from '../../storage/connection.mts';
import type {AppStore} from '../../storage/app-store.mts';
import type {LabelAnswers} from '../../agent/context-session/label-questions.mts';
import type {InventoryAnswers} from '../../agent/context-session/inventory-questions.mts';
import type {OwnershipAnswers} from '../../agent/context-session/ownership-questions.mts';
import * as contextSession from '../../agent/context-session.mts';
import * as submissions from '../../agent/repository/submissions.mts';
import * as inputQueue from '../../agent/repository/input-queue.mts';
import {SqlRepositoryError} from '../../agent/repository/sql-error.mts';
import {ContextSessionError} from '../../agent/context-session/error.mts';
import type {ReceiptIdentity, SqlImmediateReceipt, SqlFailureKind} from './types.mts';
import {SqlImmediateDiagnostic, SqlImmediateFailure, diagnostic} from './types.mts';
import * as receipts from './receipts.mts';
export const CONTEXT_PREPARE_FAMILY = 'agent.context.submission.prepare';
export interface ContextPrepareIntent {readonly request: contextSession.PrepareRequest; readonly expectedEpoch: string | null;}
export interface ContextPrepareSource {readonly store: AppStore; readonly model: readonly [ModelIdentity, string | null, string | null]; readonly labels?: LabelAnswers; readonly inventories?: InventoryAnswers; readonly ownership?: OwnershipAnswers;}
export type ContextPrepareStatus = {readonly kind: 'committed'; readonly preview: contextSession.Preview; readonly receipt: SqlImmediateReceipt}
  | {readonly kind: 'unconfirmed'; readonly detail: SqlImmediateDiagnostic};
export function identity(command: ContextPrepareIntent): ReceiptIdentity {
  const request = command.request; const nil = '00000000-0000-0000-0000-000000000000';
  if (request.conversationId === nil || request.requestId === nil || !rustTrim(request.text) || Buffer.byteLength(request.text) > 1048576
    || request.resources.length > 32 || command.expectedEpoch === nil) throw new SqlImmediateFailure('Domain', new CatalogError('InvalidInput'));
  try {request.retrieval?.validate();} catch {throw new SqlImmediateFailure('Domain', new CatalogError('InvalidInput'));}
  let bytes: Uint8Array;
  try {bytes = encodeCanonicalJsonValue({schemaVersion: 1n, request: decodeJsonValue(contextSession.PrepareRequestSerde.encode(request)),
    ...(command.expectedEpoch === null ? {} : {expectedEpoch: command.expectedEpoch})});}
  catch {throw new SqlImmediateFailure('Domain', new CatalogError('InvalidInput'));}
  return {operationId: request.requestId, kind: CONTEXT_PREPARE_FAMILY, version: 1,
    fingerprint: createHash('sha256').update('agent.context.submission.prepare:1:').update(bytes).digest()};
}
export function prepareError(command: ContextPrepareIntent, fence: ReadFence, cause: unknown): SqlImmediateFailure {
  if (!(cause instanceof ContextSessionError)) throw cause;
  if (cause.kind === 'QueueAdmissionUnknown') {
    const value = cause.detail;
    if (typeof value !== 'object' || value === null || !('request_id' in value) || typeof value.request_id !== 'string'
      || !('phase' in value) || typeof value.phase !== 'string' || !('safe_cause' in value) || typeof value.safe_cause !== 'string'
      || !('sqlite_code' in value) || !(value.sqlite_code === null || typeof value.sqlite_code === 'string' && /^SQLITE_[A-Z_]+$/.test(value.sqlite_code))
      || !('sqlite_extended_code' in value) || !(value.sqlite_extended_code === null || typeof value.sqlite_extended_code === 'number' && Number.isSafeInteger(value.sqlite_extended_code))) throw cause;
    const detail = SqlImmediateDiagnostic.forOperation(value.request_id, undefined, value.phase, value.safe_cause);
    detail.sqliteCode = value.sqlite_code; detail.sqliteExtendedCode = value.sqlite_extended_code;
    return new SqlImmediateFailure('Unknown', detail);
  }
  const errors: Record<Exclude<ContextSessionError['kind'], 'QueueAdmissionUnknown'>, readonly [SqlFailureKind, string]> = {
    InvalidInput: ['Invalid','context_prepare_invalid_input'], ConversationUnavailable: ['Invalid','context_prepare_conversation_unavailable'],
    SourceUnavailable: ['Unavailable','context_prepare_source_unavailable'], NoteTextViewUnstable: ['Unavailable','MODEL_NOTE_TEXT_VIEW_UNSTABLE'],
    SourceNotIndexed: ['Unavailable','context_prepare_source_not_indexed'], SourceNotParsed: ['Unavailable','context_prepare_source_not_parsed'],
    SourceParseFailed: ['Unavailable','context_prepare_source_parse_failed'], Budget: ['Invalid','context_prepare_budget'],
    ModelUnavailable: ['Unavailable','context_prepare_model_unavailable'], ConfirmationMismatch: ['Conflict','context_prepare_confirmation_mismatch'],
    Unavailable: ['Unavailable','context_prepare_unavailable'], NativeCatalogUnavailable: ['Unavailable','context_prepare_unavailable'],
    TaskObservationUnavailable: ['Unavailable','context_prepare_task_observation_unavailable']};
  const [kind, reason] = errors[cause.kind]; return new SqlImmediateFailure(kind, diagnostic(command.request.requestId, fence, 'context-prepare', reason));
}
export function checkEpoch(command: ContextPrepareIntent, fence: ReadFence): void {
  if (command.expectedEpoch !== null && command.expectedEpoch !== fence.epoch) throw new SqlImmediateFailure('Conflict', diagnostic(command.request.requestId, fence, 'context-prepare-epoch', 'data_epoch_changed'));
}
function invalid(command: ContextPrepareIntent, fence: ReadFence, phase: string, reason: string): SqlImmediateFailure {
  return new SqlImmediateFailure('Corrupt', diagnostic(command.request.requestId, fence, phase, reason));
}
export async function replayIn(db: Connection, command: ContextPrepareIntent, fence: ReadFence,
  receipt: readonly [SqlImmediateReceipt, string] | undefined): Promise<contextSession.Preview | null> {
  const request = command.request;
  try {await contextSession.checkConversation(db, request.conversationId);} catch (cause) {throw prepareError(command, fence, cause);}
  let record;
  try {record = await submissions.readSql(db, request.conversationId, request.requestId);}
  catch (cause) {
    if (!(cause instanceof SqlRepositoryError)) throw cause;
    if (cause.kind === 'Sql') throw receipts.storage(request.requestId, fence, 'context-prepare-read', cause.original);
    if (!(cause.original instanceof SubmissionError)) throw cause.original;
    throw invalid(command, fence, 'context-prepare-read', 'context_prepare_record_invalid');
  }
  if (!receipt) {
    if (record) throw new SqlImmediateFailure('Conflict', diagnostic(request.requestId, fence, 'context-prepare-replay', 'legacy_context_preparation_without_receipt'));
    return null;
  }
  if (!record) throw invalid(command, fence, 'context-prepare-replay', 'context_prepare_record_missing');
  if (record.input.text !== request.text) throw invalid(command, fence, 'context-prepare-replay', 'context_prepare_result_invalid');
  let link;
  try {link = await db.get('select input_id,expected_revision,result_json from agent_input_queue_previews where conversation_id=?1 and request_id=?2', request.conversationId, request.requestId);}
  catch (cause) {throw receipts.storage(request.requestId, fence, 'context-prepare-queue', cause);}
  const preview = contextSession.preview(record); const queue = request.queue;
  if (!queue && !link) { /* Non-queued preparation. */ }
  else if (queue && link && link.input_id === queue.inputId && (typeof link.expected_revision === 'bigint' || typeof link.expected_revision === 'number' && Number.isSafeInteger(link.expected_revision)) && BigInt(link.expected_revision) === queue.expectedRevision) {
    let frozen;
    try {if (typeof link.result_json !== 'string') throw new Error('invalid queue snapshot column'); frozen = inputQueue.decodePreparedSnapshot(link.result_json, request.conversationId);}
    catch {throw invalid(command, fence, 'context-prepare-queue', 'context_prepare_queue_snapshot_invalid');}
    const nextRevision = queue.expectedRevision + 1n;
    if (nextRevision > 18446744073709551615n) throw new SqlImmediateFailure('Domain', new CatalogError('InvalidInput'));
    const original = frozen.inputs().find(item => item.id === queue.inputId);
    const originalInput = original?.userInput.map(item => decodeJsonValue(UserInputSerde.encode(item)));
    const requestedInput = request.userInput.map(item => decodeJsonValue(UserInputSerde.encode(item)));
    if (frozen.revision() !== nextRevision || frozen.preparing() !== queue.inputId || !original || original.text !== request.text
      || !originalInput || !Buffer.from(encodeCanonicalJsonValue(originalInput)).equals(Buffer.from(encodeCanonicalJsonValue(requestedInput)))) throw invalid(command, fence, 'context-prepare-queue', 'context_prepare_queue_snapshot_mismatch');
    let origin;
    try {origin = await db.get('select input_id from agent_queue_submission_origins where conversation_id=?1 and request_id=?2', request.conversationId, request.requestId);}
    catch (cause) {throw receipts.storage(request.requestId, fence, 'context-prepare-queue', cause);}
    if (origin?.input_id !== link.input_id) throw invalid(command, fence, 'context-prepare-queue', 'context_prepare_queue_origin_mismatch');
    preview.queue = {inputId: queue.inputId, expectedRevision: nextRevision};
  } else throw new SqlImmediateFailure('Conflict', diagnostic(request.requestId, fence, 'context-prepare-replay', 'context_prepare_queue_not_retained'));
  let frozen;
  try {frozen = decodeJsonValue(Buffer.from(receipt[1]));
    if (!isJsonObject(frozen) || Object.keys(frozen).length !== 1 || typeof frozen.sha256 !== 'string') throw new Error('invalid');}
  catch {throw invalid(command, fence, 'context-prepare-replay', 'context_prepare_result_proof_invalid');}
  let hash: string; try {hash = previewHash(preview);} catch {throw invalid(command, fence, 'context-prepare-replay', 'context_prepare_result_encoding_invalid');}
  if (frozen.sha256 !== hash) throw invalid(command, fence, 'context-prepare-replay', 'context_prepare_result_proof_mismatch');
  return preview;
}
export function previewHash(preview: contextSession.Preview): string {return createHash('sha256').update(contextSession.PreviewSerde.encode(preview)).digest('hex');}
