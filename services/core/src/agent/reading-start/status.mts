// Original reading_start/status.rs, c54f796: inspect prior admission, never retry its worker.
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import {decodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {isNilUuid, rustTrim} from '@research-assistant/agent-core/primitives';
import type {AppStore} from '../../storage/index.mts';
import {SqlImmediateFailure, type SqlImmediateDiagnostic} from '../../data-interface/sql-immediate/types.mts';
import {Error, StartRequestSerde, type StartRequest} from '../reading-start.mts';
import {storageError} from '../reading-submission.mts';
import {StartResponse} from '../submission-response.mts';
export type Status = {type: 'started'; result: StartResponse} | {type: 'unconfirmed'; detail: SqlImmediateDiagnostic};
export interface Response {schemaVersion: number; intent: StartRequest; status: Status}
export const ResponseSerde = defineSerde<Response>({kind: 'custom', read() {throw new globalThis.Error('paper start status is serialize-only');}, write(value) {const response = value as Response; const status: JsonValue = response.status.type === 'started' ? {type: 'started', result: response.status.result.toJSON()} : {type: 'unconfirmed', detail: response.status.detail.toJSON()}; return {schemaVersion: response.schemaVersion, intent: decodeJsonValue(StartRequestSerde.encode(response.intent)), status};}});
export const agentReadPaperStartStatus = (store: AppStore, request: StartRequest, expectedEpoch: string | null): Promise<Response> => readWithEpoch(store, request, expectedEpoch);
export async function readWithEpoch(store: AppStore, request: StartRequest, expectedEpoch: string | null): Promise<Response> {
  if ([request.conversationId, request.requestId, request.contextSnapshotId].some(isNilUuid) || request.paperId === '' || request.paperContextSnapshotId === '' || rustTrim(request.model.providerId) === '' || rustTrim(request.model.modelId) === '') throw new Error('ConfirmationMismatch');
  const database = store.sharedAgentConnection(); let observed;
  try {if (expectedEpoch !== null) try {await database.checkCatalogEpoch(request.requestId, expectedEpoch, 'paper-start-status-epoch');} catch (cause) {throw new Error('Preparation', storageError(cause));} observed = await database.inspectPaperStart(request);} catch (cause) {if (cause instanceof Error) throw cause; throw new Error('RecoveryRequired');}
  return {schemaVersion: 1, intent: request, status: observed.kind === 'started' ? {type: 'started', result: new StartResponse(request.conversationId, request.requestId, observed.turnId, null, true, observed.outcome)} : {type: 'unconfirmed', detail: observed.detail}};
}
