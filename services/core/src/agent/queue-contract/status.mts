// Original queue_contract/status.rs, c54f796: frozen edit fact, never current queue substitution.
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import {decodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {QUEUE_EDIT_FAMILY, wireEdit, type QueueEditIntent, type QueueEditStatus} from '../../data-interface/sql-immediate/queue-edit/types.mts';
import type {SqlImmediateDiagnostic, SqlImmediateReceipt} from '../../data-interface/sql-immediate/types.mts';
import {CatalogMutationProofDto, CatalogMutationProofDtoSerde} from '../catalog-commands.mts';
import {state, queueStateWire, type QueueState} from '../queue-contract.mts';
export type EditStatus = {type: 'committed'; queue: QueueState; proof: CatalogMutationProofDto} | {type: 'deleted'; proof: CatalogMutationProofDto; detail: SqlImmediateDiagnostic} | {type: 'notFound'} | {type: 'unconfirmed'; detail: SqlImmediateDiagnostic};
export interface EditStatusResponse {schemaVersion: number; intent: QueueEditIntent; status: EditStatus}
export const EditStatusResponseSerde = defineSerde<EditStatusResponse>({kind: 'custom', read() {throw new Error('edit status is serialize-only');}, write(value) {
  const response = value as EditStatusResponse, intent = response.intent; let status: JsonValue;
  switch (response.status.type) {case 'committed': status = {type: 'committed', queue: queueStateWire(response.status.queue), proof: decodeJsonValue(CatalogMutationProofDtoSerde.encode(response.status.proof))}; break; case 'deleted': status = {type: 'deleted', proof: decodeJsonValue(CatalogMutationProofDtoSerde.encode(response.status.proof)), detail: response.status.detail}; break; case 'notFound': status = {type: 'notFound'}; break; case 'unconfirmed': status = {type: 'unconfirmed', detail: response.status.detail}; break;}
  return {schemaVersion: response.schemaVersion, intent: {conversationId: intent.conversationId, requestId: intent.requestId, expectedRevision: intent.expectedRevision, ...(intent.expectedEpoch === null ? {} : {expectedEpoch: intent.expectedEpoch}), scope: intent.scope, edit: wireEdit(intent.edit)!}, status};
}});
function proof(intent: QueueEditIntent, receipt: SqlImmediateReceipt): CatalogMutationProofDto {return CatalogMutationProofDto.new({operation_id: receipt.operationId, conversation_id: intent.conversationId, epoch: receipt.epoch, sql_fence: receipt.sqlFence.position, replayed: receipt.replayed}, QUEUE_EDIT_FAMILY);}
export function editStatus(intent: QueueEditIntent, status: QueueEditStatus): EditStatusResponse {
  let result: EditStatus;
  switch (status.kind) {case 'committed': result = {type: 'committed', queue: state(status.queue), proof: proof(intent, status.receipt)}; break; case 'deleted': result = {type: 'deleted', proof: proof(intent, status.receipt), detail: status.detail}; break; case 'notFound': result = {type: 'notFound'}; break; case 'unconfirmed': result = {type: 'unconfirmed', detail: status.detail}; break;}
  return {schemaVersion: 1, intent, status: result};
}
