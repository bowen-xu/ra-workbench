import {createHash} from 'node:crypto';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {CatalogError} from '@research-assistant/agent-core/conversation';
import type {ReadFence} from '@research-assistant/data-runtime';
import type {Request} from '../../agent/context-session/start.mts';
import type {Connection} from '../../storage/connection.mts';
import {uuidV5} from '../operation-identity.mts';
import {SqlImmediateFailure} from './types.mts';
import type {ReceiptIdentity} from './types.mts';
import * as receipts from './receipts.mts';
export function contextQueueIdentity(request: Request): ReceiptIdentity {
  let bytes: Uint8Array;
  try {bytes = encodeJsonValue({conversationId: request.conversationId, requestId: request.requestId,
    contextSnapshotId: request.contextSnapshotId, queue: request.queue ? {inputId: request.queue.inputId,
      expectedRevision: request.queue.expectedRevision} : null, resumeQueue: request.resumeQueue});}
  catch {throw new SqlImmediateFailure('Domain', new CatalogError('InvalidInput'));}
  return {operationId: uuidV5(request.requestId, Buffer.from('agent.context.queue.admission:v1')),
    kind: 'agent.context.queue.admission', version: 1,
    fingerprint: createHash('sha256').update('agent.context.queue.admission:1:').update(bytes).digest()};
}
export async function checkContextQueueAdmission(database: Connection, fence: ReadFence, request: Request): Promise<boolean> {
  const identity = contextQueueIdentity(request);
  await receipts.checkState(database, identity.operationId, fence, 'context-queue-admission');
  await receipts.checkCrossKind(database, identity.operationId, fence, 'context-queue-admission');
  return await receipts.lookup(database, identity, fence, 'context-queue-admission') !== undefined;
}
export async function insertContextQueueAdmission(transaction: Connection, fence: ReadFence, request: Request): Promise<void> {
  await receipts.insert(transaction, contextQueueIdentity(request), fence);
}
export async function hasLegacyAdmission(database: Connection, request: Request): Promise<boolean> {
  return await database.get('select 1 from agent_input_queue_admissions where conversation_id=?1 and request_id=?2', request.conversationId, request.requestId) !== undefined;
}
