// Original agent/paper_queue.rs, c54f796: queue user text; immutable paper context freezes at submission.
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import {isNilUuid, rustTrim} from '@research-assistant/agent-core/primitives';
import type {InputQueue} from '@research-assistant/agent-core/input-queue';
import {QueueEditIntent} from '../data-interface/sql-immediate/queue-edit.mts';
import type {AppStore} from '../storage/index.mts';
import type {Connection} from '../storage/connection.mts';
import {WorkerRetention} from './repository/catalog/worker-retention.mts';
import * as inputQueue from './repository/input-queue.mts';
import * as contract from './queue-contract.mts';
import * as submission from './reading-submission.mts';
export interface ReadRequest {conversationId: string; paperId: string}
export const ReadRequestSerde = defineSerde<ReadRequest>({kind: 'struct', denyUnknown: true, fields: {conversationId: {shape: {kind: 'uuid'}}, paperId: {shape: {kind: 'string'}}}});
export class EditRequest {
  constructor(readonly conversationId: string, readonly paperId: string, readonly requestId: string, readonly expectedRevision: bigint, readonly expectedEpoch: string | null, readonly edit: contract.Edit) {}
  intoIntent(): QueueEditIntent {validate(this); if (isNilUuid(this.requestId) || this.expectedEpoch !== null && isNilUuid(this.expectedEpoch) || this.expectedRevision >= 9_007_199_254_740_991n) throw new contract.CommandError('Invalid'); return new QueueEditIntent(this.conversationId, this.requestId, this.expectedRevision, this.expectedEpoch, {kind: 'paper', paperId: this.paperId}, contract.intoQueueEdit(this.edit));}
}
export const EditRequestSerde = defineSerde<EditRequest>({kind: 'transform', shape: {kind: 'struct', denyUnknown: true, fields: {conversationId: {shape: {kind: 'uuid'}}, paperId: {shape: {kind: 'string'}}, requestId: {shape: {kind: 'uuid'}}, expectedRevision: {shape: {kind: 'u64'}}, expectedEpoch: {shape: {kind: 'option', item: {kind: 'uuid'}}, default: null}, edit: {shape: contract.EditSerde.shape}}}, decode(value) {const v = value as EditRequest; return new EditRequest(v.conversationId, v.paperId, v.requestId, v.expectedRevision, v.expectedEpoch, v.edit);}, encode(value) {return value;}});
export interface Response {paperId: string; queue: contract.QueueState}
export const ResponseSerde = defineSerde<Response>({kind: 'custom', read() {throw new Error('paper queue response is serialize-only');}, write(value) {const response = value as Response; return {paperId: response.paperId, ...contract.queueStateWire(response.queue)};}});
function validate(request: ReadRequest): void {if (isNilUuid(request.conversationId) || rustTrim(request.paperId) === '' || Buffer.byteLength(request.paperId) > 256 || request.paperId.includes('\0')) throw new contract.CommandError('Invalid');}
function response(queue: InputQueue, paperId: string): Response {return {paperId, queue: contract.state(queue)};}
/** The package that provides the conversation's kind confirms the binding before Core reads or edits the queue. */
async function confirm(store: AppStore, request: ReadRequest): Promise<void> {
  try {await submission.confirmScope(store, request.conversationId, request.paperId, null);} catch (cause) {throw new contract.CommandError(cause instanceof submission.Error && cause.kind === 'Unbound' ? 'Closed' : 'Unavailable');}
}
async function authorize(db: Connection, conversation: string, resource: string): Promise<void> {try {await submission.checkBound(db, conversation, resource);} catch (cause) {throw new inputQueue.QueueStorageError(cause instanceof submission.Error && cause.kind === 'Unbound' ? 'Closed' : 'Storage');}}
export const agentReadPaperInputQueue = (store: AppStore, request: ReadRequest): Promise<Response> => read(store, request);
export async function read(store: AppStore, request: ReadRequest): Promise<Response> {
  validate(request); const retention = new WorkerRetention();
  try {await confirm(store, request); return await retention.spawn(async () => {let guard; try {guard = await store.connection();} catch {throw new contract.CommandError('Unavailable');} try {let queue; try {queue = await inputQueue.readChecked(guard.raw, request.conversationId, db => authorize(db, request.conversationId, request.paperId));} catch (cause) {throw contract.CommandError.from(cause);} return response(queue, request.paperId);} finally {await guard.close();}});} catch (cause) {if (cause instanceof contract.CommandError) throw cause; throw new contract.CommandError('Unavailable');} finally {await retention[Symbol.asyncDispose]();}
}
export const agentEditPaperInputQueue = (store: AppStore, request: EditRequest): Promise<Response> => edit(store, request);
export async function edit(store: AppStore, request: EditRequest): Promise<Response> {
  // The request is validated in its original order before anything is asked of a package.
  const intent = request.intoIntent(); await confirm(store, request);
  const queue = await contract.executeEdit(store, intent, new WorkerRetention()); return response(queue, request.paperId);
}
export const agentReadPaperInputQueueEditStatus = (store: AppStore, request: EditRequest): Promise<contract.EditStatusResponse> => editStatus(store, request);
export const editStatus = (store: AppStore, request: EditRequest): Promise<contract.EditStatusResponse> => contract.readEditStatus(store, request.intoIntent(), new WorkerRetention());
