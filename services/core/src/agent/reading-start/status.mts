// Original agent/reading_start/status.rs, c54f796: inspect prior admission, never retry its worker.
// The wire of the reading kind over the flow of every kind a package provides.
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import {decodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {AppStore} from '../../storage/index.mts';
import {SqlImmediateDiagnostic} from '../../data-interface/sql-immediate/types.mts';
import * as kindStatus from '../kind-start/status.mts';
import {StartRequestSerde, failureOf, startRequestOf, type StartRequest} from '../reading-start.mts';
import {StartResponse} from '../submission-response.mts';
export type Status = {type: 'started'; result: StartResponse} | {type: 'unconfirmed'; detail: SqlImmediateDiagnostic};
export interface Response {schemaVersion: number; intent: StartRequest; status: Status}
export const ResponseSerde = defineSerde<Response>({kind: 'custom', read() {throw new globalThis.Error('paper start status is serialize-only');}, write(value) {const response = value as Response; const status: JsonValue = response.status.type === 'started' ? {type: 'started', result: response.status.result.toJSON()} : {type: 'unconfirmed', detail: response.status.detail.toJSON()}; return {schemaVersion: response.schemaVersion, intent: decodeJsonValue(StartRequestSerde.encode(response.intent)), status};}});
export const agentReadPaperStartStatus = (store: AppStore, request: StartRequest, expectedEpoch: string | null): Promise<Response> => readWithEpoch(store, request, expectedEpoch);
/** Whether the submission of a start request was started; the flow inspects and asks, this only names its wire. */
export async function readWithEpoch(store: AppStore, request: StartRequest, expectedEpoch: string | null): Promise<Response> {
  try {return {schemaVersion: 1, intent: request, status: (await kindStatus.readWithEpoch(store, startRequestOf(request), expectedEpoch)).status};} catch (cause) {throw failureOf(cause);}
}
