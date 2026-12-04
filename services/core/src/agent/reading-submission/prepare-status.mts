// Original agent/reading_submission/prepare_status.rs, c54f796: status reads never authorize execution.
// The wire of the reading kind over the flow of every kind a package provides.
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import {decodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {SubmissionRecord} from '@research-assistant/agent-core/submission';
import type {AppStore} from '../../storage/index.mts';
import {SqlImmediateDiagnostic} from '../../data-interface/sql-immediate/types.mts';
import {CatalogMutationProofDto, CatalogMutationProofDtoSerde} from '../catalog-commands.mts';
import type {PreparedReceipt} from '../kind-submission.mts';
import * as kind from '../kind-submission.mts';
import {PAPER_PREPARE_FAMILY, Preview, PrepareRequestSerde, PreviewSerde, failureOf, prepareRequestOf, previewOf, type PrepareRequest} from '../reading-submission.mts';
export type Status = {type: 'committed'; proof: CatalogMutationProofDto; result: Preview} | {type: 'unconfirmed'; detail: SqlImmediateDiagnostic};
export interface Response {schemaVersion: number; intent: PrepareRequest; status: Status}
export const ResponseSerde = defineSerde<Response>({kind: 'custom', read() {throw new globalThis.Error('paper preparation status is serialize-only');}, write(value) {
  const response = value as Response;
  const status: JsonValue = response.status.type === 'committed'
    ? {type: 'committed', proof: decodeJsonValue(CatalogMutationProofDtoSerde.encode(response.status.proof)), result: decodeJsonValue(PreviewSerde.encode(response.status.result))}
    : {type: 'unconfirmed', detail: {operationId: response.status.detail.operationId, epoch: response.status.detail.epoch, sqlFence: response.status.detail.sqlFence, phase: response.status.detail.phase, safeCause: response.status.detail.safeCause, sqliteCode: response.status.detail.sqliteCode, sqliteExtendedCode: response.status.detail.sqliteExtendedCode}};
  return {schemaVersion: response.schemaVersion, intent: decodeJsonValue(PrepareRequestSerde.encode(response.intent)), status};
}});
export function committed(request: PrepareRequest, record: SubmissionRecord, receipt: PreparedReceipt): Response {
  const result = Preview.fromRecord(record, {conversationId: request.conversationId, requestId: request.requestId, paperId: request.paperId, paperContextSnapshotId: request.paperContextSnapshotId});
  const proof = CatalogMutationProofDto.new({operation_id: receipt.operationId, conversation_id: request.conversationId, epoch: receipt.epoch, sql_fence: receipt.sqlFence, replayed: receipt.replayed}, PAPER_PREPARE_FAMILY);
  return {schemaVersion: 1, intent: request, status: {type: 'committed', proof, result}};
}
/** The flow's answer in the shape of the wire. */
export const responseOf = (request: PrepareRequest, response: kind.prepareStatus.Response): Response =>
  ({schemaVersion: 1, intent: request, status: response.status.type === 'committed' ? {type: 'committed', proof: response.status.proof, result: previewOf(response.status.result)} : response.status});
export const agentReadPaperSubmissionPrepareStatus = (store: AppStore, request: PrepareRequest, expectedEpoch: string | null): Promise<Response> => readWithEpoch(store, request, expectedEpoch);
/** What the package that provides the conversation's kind settled for a request; the flow reads, this only names its wire. */
export async function readWithEpoch(store: AppStore, request: PrepareRequest, expectedEpoch: string | null): Promise<Response> {
  try {return responseOf(request, await kind.prepareStatus.readWithEpoch(store, prepareRequestOf(request), expectedEpoch));} catch (cause) {throw failureOf(cause);}
}
