// Original agent/note_queue.rs, c54f796: editing saved-note queues never prepares or starts a turn.
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import {decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {isNilUuid} from '@research-assistant/agent-core/primitives';
import type {AppStore} from '../storage/index.mts';
import type {Connection} from '../storage/connection.mts';
import {QueueEditIntent} from '../data-interface/sql-immediate/queue-edit.mts';
import * as contract from './queue-contract.mts';
import {Scope, ScopeSerde} from './note-scope.mts';
import {WorkerRetention} from './repository/catalog/worker-retention.mts';
import * as inputQueue from './repository/input-queue.mts';
import {Error as SubmissionError} from './note-submission.mts';
export {Scope};
export function validateScope(scope: Scope, conversation: string): void {if (isNilUuid(conversation) || isNilUuid(Scope.resource(scope).id())) throw new contract.CommandError('Invalid');}
export async function authorizeScope(scope: Scope, db: Connection, conversation: string): Promise<void> {try {await Scope.resource(scope).checkBinding(db, conversation);} catch (cause) {throw new inputQueue.QueueStorageError(cause instanceof SubmissionError && cause.kind === 'Unbound' ? 'Closed' : 'Storage');}}
export interface ReadRequest {conversationId: string; scope: Scope}
export const ReadRequestSerde = defineSerde<ReadRequest>({kind: 'struct', denyUnknown: true, fields: {conversationId: {shape: {kind: 'uuid'}}, scope: {shape: ScopeSerde.shape}}});
export class EditRequest {
  constructor(readonly conversationId: string, readonly scope: Scope, readonly requestId: string, readonly expectedRevision: bigint, readonly expectedEpoch: string | null, readonly edit: contract.Edit) {}
  intoIntent(): QueueEditIntent {validateScope(this.scope, this.conversationId); if (isNilUuid(this.requestId) || this.expectedEpoch !== null && isNilUuid(this.expectedEpoch) || this.expectedRevision >= 9_007_199_254_740_991n) throw new contract.CommandError('Invalid'); return new QueueEditIntent(this.conversationId, this.requestId, this.expectedRevision, this.expectedEpoch, {kind: this.scope.kind, resourceId: this.scope.resourceId}, contract.intoQueueEdit(this.edit));}
}
export const EditRequestSerde = defineSerde<EditRequest>({kind: 'transform', shape: {kind: 'struct', denyUnknown: true, fields: {conversationId: {shape: {kind: 'uuid'}}, scope: {shape: ScopeSerde.shape}, requestId: {shape: {kind: 'uuid'}}, expectedRevision: {shape: {kind: 'u64'}}, expectedEpoch: {shape: {kind: 'option', item: {kind: 'uuid'}}, default: null}, edit: {shape: contract.EditSerde.shape}}}, decode(value) {const v = value as EditRequest; return new EditRequest(v.conversationId, v.scope, v.requestId, v.expectedRevision, v.expectedEpoch, v.edit);}, encode(value) {return value;}});
export interface Response {scope: Scope; queue: contract.QueueState}
export const ResponseSerde = defineSerde<Response>({kind: 'custom', read() {throw new Error('note queue response is serialize-only');}, write(value) {const response = value as Response; return {scope: decodeJsonValue(ScopeSerde.encode(response.scope)), ...contract.queueStateWire(response.queue)};}});
export const agentReadNoteInputQueue = (store: AppStore, request: ReadRequest): Promise<Response> => read(store, request);
export const agentEditNoteInputQueue = (store: AppStore, request: EditRequest): Promise<Response> => edit(store, request);
export async function read(store: AppStore, request: ReadRequest): Promise<Response> {validateScope(request.scope, request.conversationId); const retained = new WorkerRetention(); try {return await retained.spawn(async () => {let guard; try {guard = await store.connection();} catch {throw new contract.CommandError('Unavailable');} try {let queue; try {queue = await inputQueue.readChecked(guard.raw, request.conversationId, db => authorizeScope(request.scope, db, request.conversationId));} catch (cause) {throw contract.CommandError.from(cause);} return {scope: request.scope, queue: contract.state(queue)};} finally {await guard.close();}});} catch (cause) {if (cause instanceof contract.CommandError) throw cause; throw new contract.CommandError('Unavailable');} finally {await retained[Symbol.asyncDispose]();}}
export async function edit(store: AppStore, request: EditRequest): Promise<Response> {const scope = request.scope, queue = await contract.executeEdit(store, request.intoIntent(), new WorkerRetention()); return {scope, queue: contract.state(queue)};}
export const agentReadNoteInputQueueEditStatus = (store: AppStore, request: EditRequest): Promise<contract.EditStatusResponse> => editStatus(store, request);
export const editStatus = (store: AppStore, request: EditRequest): Promise<contract.EditStatusResponse> => contract.readEditStatus(store, request.intoIntent(), new WorkerRetention());
