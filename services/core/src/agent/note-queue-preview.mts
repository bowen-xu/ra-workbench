// Original note_queue_preview.rs, c54f796: heads freeze in the original Note preparation transaction.
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { isNilUuid } from '@research-assistant/agent-core/primitives';
import { SubmissionInputSerde, type SubmissionInput, type SubmissionRecord } from '@research-assistant/agent-core/submission';
import type { InputQueue } from '@research-assistant/agent-core/input-queue';
import type { AppStore } from '../storage/index.mts';
import type { AgentModelResolver } from './model.mts';
import { Scope, ScopeSerde } from './note-scope.mts';
import { ResponseSerde as QueueResponseSerde, validateScope, authorizeScope, observeScopeTarget, type ReadRequest, type Response as QueueResponse } from './note-queue.mts';
import { authorizeRecord } from './note-queue-admission.mts';
import * as submission from './note-submission.mts';
import { Selection } from './note-submission/source.mts';
import * as readingSubmission from './linked-note-submission.mts';
import * as contract from './queue-contract.mts';
import * as inputQueue from './repository/input-queue.mts';

export type Submission = {
  kind: 'note';
  request: submission.PrepareRequest;
} | {
  kind: 'readingNote';
  request: readingSubmission.PrepareRequest;
};
export const SubmissionSerde = defineSerde<Submission>({
  kind: 'enum',
  tag: 'kind',
  content: 'request',
  denyUnknown: true,
  variants: [
    { name: 'note', shape: submission.PrepareRequestSerde.shape },
    { name: 'readingNote', shape: readingSubmission.PrepareRequestSerde.shape },
  ],
});

export function selected(value: Submission): submission.SelectedRequest {
  const request = value.request;
  return {
    userInput: request.userInput,
    conversationId: request.conversationId,
    requestId: request.requestId,
    text: request.text,
    context: value.kind === 'note' ? Selection.Page(value.request.context) : Selection.Reading(value.request.context),
    retrieval: request.retrieval,
    model: request.model,
    sessionConfig: null,
    turnConfig: null,
  };
}

export interface PrepareRequest {
  inputId: string;
  expectedRevision: bigint;
  submission: Submission;
}
export const PrepareRequestSerde = defineSerde<PrepareRequest>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    inputId: { shape: { kind: 'uuid' } },
    expectedRevision: { shape: { kind: 'u64' } },
    submission: { shape: SubmissionSerde.shape },
  },
});

export interface CancelRequest {
  conversationId: string;
  scope: Scope;
  requestId: string;
  expectedRevision: bigint;
  inputId: string;
  previewRequestId: string;
}
export const CancelRequestSerde = defineSerde<CancelRequest>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    conversationId: { shape: { kind: 'uuid' } },
    scope: { shape: ScopeSerde.shape },
    requestId: { shape: { kind: 'uuid' } },
    expectedRevision: { shape: { kind: 'u64' } },
    inputId: { shape: { kind: 'uuid' } },
    previewRequestId: { shape: { kind: 'uuid' } },
  },
});

export class FrozenRecord {
  constructor(readonly conversationId: string, readonly requestId: string, readonly turnId: string, readonly contextSnapshotId: string, readonly input: SubmissionInput) { }
  static from(record: SubmissionRecord): FrozenRecord {
    return new FrozenRecord(record.conversation_id, record.request_id, record.turn_id, record.context_snapshot_id, record.input);
  }
}
export const FrozenRecordSerde = defineSerde<FrozenRecord>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    conversationId: { shape: { kind: 'uuid' } },
    requestId: { shape: { kind: 'uuid' } },
    turnId: { shape: { kind: 'uuid' } },
    contextSnapshotId: { shape: { kind: 'uuid' } },
    input: { shape: SubmissionInputSerde.shape },
  },
});

export interface Preview {
  schemaVersion: number;
  inputId: string;
  scope: Scope;
  record: FrozenRecord;
  queue: QueueResponse;
}
export const PreviewSerde = defineSerde<Preview>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    schemaVersion: { shape: { kind: 'u8' } },
    inputId: { shape: { kind: 'uuid' } },
    scope: { shape: ScopeSerde.shape },
    record: { shape: FrozenRecordSerde.shape },
    queue: { shape: QueueResponseSerde.shape },
  },
});

export class Error extends globalThis.Error {
  constructor(readonly kind: 'Invalid' | 'Preparation' | 'Queue', readonly original: submission.Error | contract.CommandError | null = null) {
    super(kind);
    this.name = 'NoteQueuePreviewError';
  }
  static from(cause: unknown): Error {
    if (cause instanceof Error)
      return cause;
    if (cause instanceof submission.Error)
      return new Error('Preparation', cause);
    if (cause instanceof contract.CommandError)
      return new Error('Queue', cause);
    if (cause instanceof inputQueue.QueueStorageError) {
      return new Error('Queue', contract.CommandError.from(cause));
    }
    throw cause;
  }
  toJSON() {
    return {
      code: this.kind.slice(0, 1).toLowerCase() + this.kind.slice(1),
      ...(this.kind === 'Invalid' ? {} : { reason: this.original!.toJSON() }),
    };
  }
}
export const ErrorSerde = defineSerde<Error>({
  kind: 'custom',
  read() {
    throw new globalThis.Error('note queue preview error is serialize-only');
  },
  write(value) {
    return (value as Error).toJSON();
  },
});

export function response(record: SubmissionRecord, queue: InputQueue, scope: Scope): Preview {
  try {
    submission.validateRecord(record, Scope.resource(scope));
  } catch (cause) {
    throw Error.from(cause);
  }
  const inputId = queue.preparing();
  if (inputId === null) {
    throw new Error('Queue', new contract.CommandError('Corrupt'));
  }
  let state;
  try {
    state = contract.state(queue);
  } catch (cause) {
    throw Error.from(cause);
  }
  return {
    schemaVersion: 1,
    inputId,
    scope,
    record: FrozenRecord.from(record),
    queue: { scope, queue: state },
  };
}
export const agentPrepareNoteQueuePreview = (store: AppStore, models: AgentModelResolver, request: PrepareRequest): Promise<Preview> => prepare(store, models, request);

export async function prepare(store: AppStore, models: AgentModelResolver, request: PrepareRequest): Promise<Preview> {
  if (isNilUuid(request.inputId) || request.expectedRevision >= 9007199254740991n) {
    throw new Error('Invalid');
  }
  const picked = selected(request.submission);
  const scope = Scope.from(picked.context.resource());
  let record, queue;
  try {
    [record, queue] = await submission.prepareSelectedWith(store, models, picked, async (tx, receipt, input) => {
      try {
        return await inputQueue.preparePreviewIn(tx, receipt.conversationId, receipt.requestId, request.expectedRevision, request.inputId, input);
      } catch (cause) {
        throw Error.from(cause);
      }
    });
  } catch (cause) {
    throw Error.from(cause);
  }
  return response(record, queue, scope);
}
export const agentReadPendingNoteQueuePreview = (store: AppStore, request: ReadRequest): Promise<Preview | null> => readPending(store, request);

export async function readPending(store: AppStore, request: ReadRequest): Promise<Preview | null> {
  try {
    validateScope(request.scope, request.conversationId);
  } catch (cause) {
    throw Error.from(cause);
  }
  let observed;
  try {
    observed = await observeScopeTarget(store, request.scope);
  } catch {
    throw new Error('Queue', new contract.CommandError('Unavailable'));
  }
  let guard;
  try {
    guard = await store.connection();
  } catch {
    throw new Error('Queue', new contract.CommandError('Unavailable'));
  }
  try {
    let pending;
    try {
      pending = await inputQueue.readPendingPreviewChecked(guard.raw, request.conversationId, db => authorizeScope(request.scope, db, request.conversationId, observed));
    } catch (cause) {
      throw Error.from(cause);
    }
    return pending === null ? null : response(pending[0], pending[1], request.scope);
  } finally {
    await guard.close();
  }
}
export const agentCancelNoteQueuePreview = (store: AppStore, request: CancelRequest): Promise<QueueResponse> => cancel(store, request);

export async function cancel(store: AppStore, request: CancelRequest): Promise<QueueResponse> {
  try {
    validateScope(request.scope, request.conversationId);
  } catch (cause) {
    throw Error.from(cause);
  }
  if (request.expectedRevision >= 9007199254740991n) {
    throw new Error('Invalid');
  }
  let observed;
  try {
    observed = await observeScopeTarget(store, request.scope);
  } catch {
    throw new Error('Queue', new contract.CommandError('Unavailable'));
  }
  let guard;
  try {
    guard = await store.connection();
  } catch {
    throw new Error('Queue', new contract.CommandError('Unavailable'));
  }
  try {
    let queue;
    try {
      queue = await inputQueue.cancelPreviewChecked(guard.raw, request.conversationId, request.requestId, request.expectedRevision, request.inputId, request.previewRequestId, async (db) => {
        await authorizeRecord(db, {
          conversationId: request.conversationId,
          requestId: request.previewRequestId,
          resource: Scope.resource(request.scope),
        }, observed);
      });
    } catch (cause) {
      throw Error.from(cause);
    }
    let state;
    try {
      state = contract.state(queue);
    } catch (cause) {
      throw Error.from(cause);
    }
    return { scope: request.scope, queue: state };
  } finally {
    await guard.close();
  }
}
