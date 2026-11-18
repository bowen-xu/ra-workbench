// Original reading_submission/prepare_status.rs, c54f796: status reads never authorize execution.
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import {decodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {SubmissionRecord} from '@research-assistant/agent-core/submission';
import type {AppStore} from '../../storage/index.mts';
import {SqlImmediateDiagnostic, type SqlImmediateReceipt} from '../../data-interface/sql-immediate/types.mts';
import {PAPER_PREPARE_FAMILY, PaperPrepareIntent, type PaperPrepareStatus} from '../../data-interface/sql-immediate/paper-prepare.mts';
import {CatalogMutationProofDto, CatalogMutationProofDtoSerde} from '../catalog-commands.mts';
import {Error, Preview, PrepareRequestSerde, PreviewSerde, storageError, type PrepareRequest} from '../reading-submission.mts';
export type Status = {type: 'committed'; proof: CatalogMutationProofDto; result: Preview} | {type: 'unconfirmed'; detail: SqlImmediateDiagnostic};
export interface Response {schemaVersion: number; intent: PrepareRequest; status: Status}
export const ResponseSerde = defineSerde<Response>({kind: 'custom', read() {throw new globalThis.Error('paper preparation status is serialize-only');}, write(value) {
  const response = value as Response;
  const status: JsonValue = response.status.type === 'committed'
    ? {type: 'committed', proof: decodeJsonValue(CatalogMutationProofDtoSerde.encode(response.status.proof)), result: decodeJsonValue(PreviewSerde.encode(response.status.result))}
    : {type: 'unconfirmed', detail: {operationId: response.status.detail.operationId, epoch: response.status.detail.epoch, sqlFence: response.status.detail.sqlFence, phase: response.status.detail.phase, safeCause: response.status.detail.safeCause, sqliteCode: response.status.detail.sqliteCode, sqliteExtendedCode: response.status.detail.sqliteExtendedCode}};
  return {schemaVersion: response.schemaVersion, intent: decodeJsonValue(PrepareRequestSerde.encode(response.intent)), status};
}});
export function committed(request: PrepareRequest, record: SubmissionRecord, receipt: SqlImmediateReceipt): Response {
  const result = Preview.fromRecord(record, {conversationId: request.conversationId, requestId: request.requestId, paperId: request.paperId, paperContextSnapshotId: request.paperContextSnapshotId});
  const proof = CatalogMutationProofDto.new({operation_id: receipt.operationId, conversation_id: request.conversationId, epoch: receipt.epoch, sql_fence: receipt.sqlFence.position, replayed: receipt.replayed}, PAPER_PREPARE_FAMILY);
  return {schemaVersion: 1, intent: request, status: {type: 'committed', proof, result}};
}
export const agentReadPaperSubmissionPrepareStatus = (store: AppStore, request: PrepareRequest, expectedEpoch: string | null): Promise<Response> => readWithEpoch(store, request, expectedEpoch);
export async function readWithEpoch(store: AppStore, request: PrepareRequest, expectedEpoch: string | null): Promise<Response> {
  const database = store.sharedAgentConnection(), intent = new PaperPrepareIntent(request, expectedEpoch); let status: PaperPrepareStatus;
  const binding = store.nativeNoteTrace();
  if (binding !== null) status = await binding.service.paperPrepareStatus(store, binding.packageKey, intent);
  else {
    let source; try {source = store.requirePaperReadingSource();} catch {throw new Error('Unavailable');}
    try {status = await database.paperPrepareStatus(intent, source);} catch (cause) {throw storageError(cause);}
  }
  if (status.kind === 'committed') return committed(request, status.record, status.receipt);
  return {schemaVersion: 1, intent: request, status: {type: 'unconfirmed', detail: status.detail}};
}
