import { toU64 } from '@research-assistant/workbench-backend-sdk/integers';
// Original context_session/queue.rs: conversation-scoped shared durable input queue; no second scheduler.
import { defineSerde, normalizeUuid } from '@research-assistant/workbench-backend-sdk/serde';
import { isNilUuid } from '@research-assistant/agent-core/primitives';
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import type { Connection } from '../../storage/connection.mts';
import type { AppStore } from '../../storage/index.mts';
import { WorkerRetention } from '../repository/catalog/worker-retention.mts';
import * as inputQueue from '../repository/input-queue.mts';
import * as contract from '../queue-contract.mts';
import { QueueEditIntent } from '../../data-interface/sql-immediate/queue-edit.mts';
import { Error } from './error.mts';
import { checkConversation, preview, type Preview } from './index.mts';

export { admitManaged } from './queue/admission-managed.mts';

export interface Scope {
  conversationId: string;
}

export interface EditRequest {
  conversationId: string;
  requestId: string;
  expectedRevision: bigint;
  expectedEpoch: string | null;
  edit: contract.Edit;
}
export const ScopeSerde = defineSerde<Scope>({
  kind: 'struct',
  denyUnknown: true,
  fields: { conversationId: { shape: { kind: 'uuid' } } },
});
export const EditRequestSerde = defineSerde<EditRequest>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    conversationId: { shape: { kind: 'uuid' } },
    requestId: { shape: { kind: 'uuid' } },
    expectedRevision: { shape: { kind: 'u64' } },
    expectedEpoch: { shape: { kind: 'option', item: { kind: 'uuid' } }, default: null },
    edit: { shape: contract.EditSerde.shape },
  },
});

export function intoIntent(request: EditRequest): QueueEditIntent {
  if (isNilUuid(request.conversationId) || isNilUuid(request.requestId) || request.expectedEpoch !== null && isNilUuid(request.expectedEpoch) || request.expectedRevision >= 9007199254740991n) {
    throw new contract.CommandError('Invalid');
  }
  return new QueueEditIntent(request.conversationId, request.requestId, request.expectedRevision, request.expectedEpoch, { kind: 'context' }, contract.intoQueueEdit(request.edit));
}

export async function authorize(db: Connection, id: string): Promise<void> {
  try {
    await checkConversation(db, id);
  } catch (cause) {
    throw new inputQueue.Error(cause instanceof Error && cause.kind === 'ConversationUnavailable' ? 'Closed' : 'Storage');
  }
}
export const agentReadContextInputQueue = (store: AppStore, request: Scope) => readQueue(store, request);

export function readQueue(store: AppStore, request: Scope) {
  return readQueueRetained(store, request, new WorkerRetention());
}

export function readQueueRetained(store: AppStore, request: Scope, retention: WorkerRetention) {
  return retention.spawn(async () => {
    const guard = await store.connection();
    try {
      return contract.state(await inputQueue.readChecked(guard.raw, request.conversationId, db => authorize(db, request.conversationId)));
    } finally {
      await guard.close();
    }
  });
}
export const agentEditContextInputQueue = (store: AppStore, request: EditRequest) => editQueue(store, request);

export function editQueue(store: AppStore, request: EditRequest) {
  return editQueueRetained(store, request, new WorkerRetention());
}

export async function editQueueRetained(store: AppStore, request: EditRequest, retention: WorkerRetention) {
  return contract.state(await contract.executeEdit(store, intoIntent(request), retention));
}
export const agentReadContextInputQueueEditStatus = (store: AppStore, request: EditRequest) => editStatus(store, request);

export function editStatus(store: AppStore, request: EditRequest) {
  return contract.readEditStatus(store, intoIntent(request), new WorkerRetention());
}
export const agentReadPendingContextQueuePreview = (store: AppStore, request: Scope) => pendingQueue(store, request);

export async function pendingQueue(store: AppStore, request: Scope): Promise<Preview | null> {
  const guard = await store.connection();
  try {
    let pending;
    try {
      pending = await inputQueue.readPendingPreviewChecked(guard.raw, request.conversationId, db => authorize(db, request.conversationId));
    } catch {
      throw new Error('Unavailable');
    }
    if (pending === null)
      return null;
    const [record, state] = pending, preparing = state.preparing();
    if (preparing === null)
      throw new Error('Unavailable');
    return {
      ...preview(record),
      queue: { inputId: preparing, expectedRevision: state.revision() },
    };
  } finally {
    await guard.close();
  }
}

export async function restorePreview(db: Connection, record: SubmissionRecord): Promise<Preview> {
  let link;
  try {
    link = await db.get('select p.input_id,a.expected_revision from agent_input_queue_previews p left join agent_input_queue_admissions a on a.input_id=p.input_id where p.conversation_id=?1 and p.request_id=?2', [record.conversation_id, record.request_id]);
  } catch {
    throw new Error('Unavailable');
  }
  const result = preview(record);
  if (link === undefined)
    return result;
  let inputId;
  try {
    if (typeof link.input_id !== 'string')
      throw new Error('Unavailable');
    inputId = normalizeUuid(link.input_id);
  } catch {
    throw new Error('Unavailable');
  }
  let expected: bigint;
  if (link.expected_revision !== null) {
    try {
      const revision = link.expected_revision;
      if (typeof revision !== 'number' && typeof revision !== 'bigint') {
        throw new Error('Unavailable');
      }
      expected = toU64(revision);
    } catch {
      throw new Error('Unavailable');
    }
  } else {
    let state;
    try {
      state = await inputQueue.readChecked(db, record.conversation_id, db => authorize(db, record.conversation_id));
    } catch {
      throw new Error('Unavailable');
    }
    if (state.preparing() !== inputId)
      throw new Error('ConfirmationMismatch');
    expected = state.revision();
  }
  result.queue = { inputId, expectedRevision: expected };
  return result;
}

export function admissionError(error: inputQueue.Error): Error {
  return error.kind === 'Queue' ? new Error(error.queueError?.code === 'Invalid' ? 'InvalidInput' : 'ConfirmationMismatch') : new Error(error.kind === 'Closed' ? 'ConversationUnavailable' : 'Unavailable');
}
