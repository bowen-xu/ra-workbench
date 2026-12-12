// Original workspace_queued_compaction: typed compact preparation, discovery, terminal acknowledgement.
import { defineSerde, writeShape } from '@research-assistant/workbench-backend-sdk/serde';
import { decodeJsonValue, isJsonObject, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { TurnOutcomeSerde, type TurnOutcome } from '@research-assistant/agent-core/protocol';
import type { CatalogError } from '@research-assistant/agent-core/conversation';
import type { AgentModelResolver } from './model.mts';
import type { PrepareIntent, ReadIntent, SettleIntent, QueuedCompactionState } from './repository/input-queue/queued-compaction.mts';
import { PrepareRequestSerde, PreviewError, SubmissionPreview, SubmissionPreviewSerde, intoSubmissionRequest, type PrepareRequest } from './workspace-submission-commands.mts';
import { CommandError, QueueResponseSerde, response, type QueueResponse } from './workspace-queue.mts';
import { QueuePreviewResponseSerde, type QueuePreviewResponse, CancelStatusResponse, CancelStatusResponseSerde } from './workspace-queue-preview.mts';
import { WorkspaceFailure, WorkspaceStorageError, type WorkspaceSubmissionError, type WorkspaceSubmissionService } from './workspace-submission.mts';
import { WorkspacePreparationDiagnosticSerde } from './workspace-submission/diagnostics.mts';
import { SqlImmediateFailure, SqlImmediateFailureSerde } from '../data-interface/sql-immediate/types.mts';

export interface Prepare {
  inputId: string;
  expectedQueueRevision: bigint;
  previousRequestId: string | null;
  submission: PrepareRequest;
  expectedRevision: bigint;
}
export const PrepareSerde = defineSerde<Prepare>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    inputId: { shape: { kind: 'uuid' } },
    expectedQueueRevision: { shape: { kind: 'u64' } },
    previousRequestId: { shape: { kind: 'option', item: { kind: 'uuid' } }, required: true },
    submission: { shape: { kind: 'ref', resolve: () => PrepareRequestSerde.shape } },
    expectedRevision: { shape: { kind: 'u64' } },
  },
});

export interface Read {
  conversationId: string;
  resourceId: string;
  inputId: string;
  requestId: string | null;
}
export const ReadSerde = defineSerde<Read>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    conversationId: { shape: { kind: 'uuid' } },
    resourceId: { shape: { kind: 'uuid' } },
    inputId: { shape: { kind: 'uuid' } },
    requestId: { shape: { kind: 'option', item: { kind: 'uuid' } }, required: true },
  },
});

export interface Settle {
  operationId: string;
  conversationId: string;
  resourceId: string;
  inputId: string;
  requestId: string;
  expectedQueueRevision: bigint;
  claimRevision: bigint;
}
export const SettleSerde = defineSerde<Settle>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    operationId: { shape: { kind: 'uuid' } },
    conversationId: { shape: { kind: 'uuid' } },
    resourceId: { shape: { kind: 'uuid' } },
    inputId: { shape: { kind: 'uuid' } },
    requestId: { shape: { kind: 'uuid' } },
    expectedQueueRevision: { shape: { kind: 'u64' } },
    claimRevision: { shape: { kind: 'u64' } },
  },
});

export interface Preview {
  schemaVersion: number;
  kind: 'compact';
  inputId: string;
  requestId: string;
  claimRevision: bigint;
  expectedRevision: bigint;
  preview: SubmissionPreview;
  queue: QueueResponse;
  outcome: TurnOutcome | null;
  current: boolean;
  retirement: CancelStatusResponse | null;
}
export const PreviewSerde = defineSerde<Preview>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    schemaVersion: { shape: { kind: 'u8' } },
    kind: { shape: { kind: 'string' } },
    inputId: { shape: { kind: 'uuid' } },
    requestId: { shape: { kind: 'uuid' } },
    claimRevision: { shape: { kind: 'u64' } },
    expectedRevision: { shape: { kind: 'u64' } },
    preview: { shape: { kind: 'ref', resolve: () => SubmissionPreviewSerde.shape } },
    queue: { shape: { kind: 'ref', resolve: () => QueueResponseSerde.shape } },
    outcome: { shape: { kind: 'option', item: TurnOutcomeSerde.shape } },
    current: { shape: { kind: 'bool' } },
    retirement: {
      shape: {
        kind: 'option',
        item: { kind: 'ref', resolve: () => CancelStatusResponseSerde.shape },
      },
      skipNone: true,
    },
  },
});
export type Discovery = Preview | {
  schemaVersion: number;
  kind: 'submission';
  preview: QueuePreviewResponse;
};
export const DiscoverySerde = defineSerde<Discovery>({
  kind: 'custom',
  read() {
    throw new globalThis.Error('queued compaction discovery is serialize-only');
  },
  write(input) {
    const value = input as Discovery;
    return value.kind === 'compact' ? decodeJsonValue(PreviewSerde.encode(value)) : {
      schemaVersion: value.schemaVersion,
      kind: value.kind,
      preview: decodeJsonValue(QueuePreviewResponseSerde.encode(value.preview)),
    };
  },
});

export interface Settled {
  schemaVersion: number;
  inputId: string;
  requestId: string;
  queue: QueueResponse;
  outcome: TurnOutcome;
}
export const SettledSerde = defineSerde<Settled>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    schemaVersion: { shape: { kind: 'u8' } },
    inputId: { shape: { kind: 'uuid' } },
    requestId: { shape: { kind: 'uuid' } },
    queue: { shape: { kind: 'ref', resolve: () => QueueResponseSerde.shape } },
    outcome: { shape: TurnOutcomeSerde.shape },
  },
});

export interface StorageFailure {
  conversationId: string;
  requestId: string | null;
  operationId: string;
  cause: SqlImmediateFailure;
}

export class QueuedCompactionError extends globalThis.Error {
  constructor(readonly kind: 'Invalid' | 'Preparation' | 'Queue' | 'Storage' | 'Sourced', readonly original: PreviewError | CommandError | StorageFailure | WorkspaceFailure<QueuedCompactionError> | null = null) {
    super(kind, { cause: original });
  }
  static source(original: WorkspaceSubmissionError, intent: PrepareIntent): QueuedCompactionError {
    const [cause, source] = original.splitSource();
    const error = cause.kind === 'Storage' ? this.data((cause.original as WorkspaceStorageError).intoInner(), intent.conversationId, intent.requestId, intent.requestId) : this.preparation(cause);
    return source === null ? error : new QueuedCompactionError('Sourced', new WorkspaceFailure(error, source, intent.conversationId, intent.resourceId, intent.requestId, intent.inputId));
  }
  static preparation(error: WorkspaceSubmissionError): QueuedCompactionError {
    return new QueuedCompactionError('Preparation', PreviewError.from(error));
  }
  static data(error: SqlImmediateFailure, conversationId: string, requestId: string | null, operationId: string): QueuedCompactionError {
    if (error.kind === 'Domain') {
      const domain = error.reason as CatalogError;
      const kinds = {
        InvalidInput: 'Invalid',
        Conflict: 'Conflict',
        Busy: 'Busy',
        NotFound: 'Closed',
        TooLarge: 'Capacity',
        Corrupt: 'Corrupt',
        Unavailable: 'Unavailable',
      } as const;
      return new QueuedCompactionError('Queue', new CommandError(kinds[domain.code]));
    }
    return new QueuedCompactionError('Storage', {
      conversationId,
      requestId,
      operationId,
      cause: error,
    });
  }
  toJSON(): JsonValue {
    if (this.kind === 'Sourced') {
      return (this.original as WorkspaceFailure<QueuedCompactionError>).toValue(QueuedCompactionErrorSerde, WorkspacePreparationDiagnosticSerde);
    }
    if (this.kind === 'Invalid')
      return { code: 'invalid' };
    if (this.kind === 'Storage') {
      const value = this.original as StorageFailure;
      const failure = writeShape(SqlImmediateFailureSerde.shape, value.cause);
      if (!isJsonObject(failure)) {
        throw new TypeError('SQL immediate failure object required');
      }
      return {
        code: 'storage',
        reason: {
          conversationId: value.conversationId,
          requestId: value.requestId,
          operationId: value.operationId,
          ...failure,
        },
      };
    }
    return {
      code: this.kind === 'Queue' ? 'queue' : 'preparation',
      reason: (this.original as PreviewError | CommandError).toJSON(),
    };
  }
}
export { QueuedCompactionError as Error };
export const QueuedCompactionErrorSerde = defineSerde<QueuedCompactionError>({
  kind: 'custom',
  read() {
    throw new globalThis.Error('queued compaction error is serialize-only');
  },
  write(value) {
    return (value as QueuedCompactionError).toJSON();
  },
});

export function preview(state: QueuedCompactionState, resourceId: string, inputId: string): Preview {
  let retirement: CancelStatusResponse | null = null;
  try {
    if (state.retirement !== null) {
      retirement = CancelStatusResponse.committed(state.retirement);
    }
    return {
      schemaVersion: 1,
      kind: 'compact',
      inputId,
      requestId: state.record.request_id,
      claimRevision: state.claimRevision,
      expectedRevision: state.expectedRevision,
      preview: SubmissionPreview.fromRecord(state.record, resourceId),
      queue: response(state.queue, resourceId),
      outcome: state.outcome,
      current: state.current,
      retirement,
    };
  } catch (cause) {
    throw new QueuedCompactionError('Queue', cause as CommandError);
  }
}

export async function prepare(service: WorkspaceSubmissionService, models: AgentModelResolver, request: Prepare): Promise<Preview> {
  let requestJson;
  try {
    requestJson = decodeJsonValue(PrepareSerde.encode(request));
  } catch {
    throw new QueuedCompactionError('Invalid');
  }
  const intent: PrepareIntent = {
    conversationId: request.submission.conversationId,
    resourceId: request.submission.context.resourceId,
    inputId: request.inputId,
    requestId: request.submission.requestId,
    expectedQueueRevision: request.expectedQueueRevision,
    expectedRevision: request.expectedRevision,
    previousRequestId: request.previousRequestId,
    requestJson,
  };
  return preview(await service.prepareQueuedCompaction(models, intent, intoSubmissionRequest(request.submission)), intent.resourceId, intent.inputId);
}

export async function read(service: WorkspaceSubmissionService, request: Read): Promise<Discovery | null> {
  const intent: ReadIntent = {
    conversationId: request.conversationId,
    resourceId: request.resourceId,
    inputId: request.inputId,
    requestId: request.requestId,
  };
  const state = await service.readQueuedCompaction(intent);
  if (state === null)
    return null;
  if (state.kind === 'Compact') {
    return preview(state.value, request.resourceId, request.inputId);
  }
  try {
    return {
      schemaVersion: 1,
      kind: 'submission',
      preview: {
        schemaVersion: 1,
        inputId: request.inputId,
        preview: SubmissionPreview.fromRecord(state.record, request.resourceId),
        queue: response(state.queue, request.resourceId),
      },
    };
  } catch (cause) {
    throw new QueuedCompactionError('Queue', cause as CommandError);
  }
}

export async function settle(service: WorkspaceSubmissionService, request: Settle): Promise<Settled> {
  const intent: SettleIntent = {
    operationId: request.operationId,
    conversationId: request.conversationId,
    resourceId: request.resourceId,
    inputId: request.inputId,
    requestId: request.requestId,
    expectedQueueRevision: request.expectedQueueRevision,
    claimRevision: request.claimRevision,
  };
  const state = await service.settleQueuedCompaction(intent);
  try {
    return {
      schemaVersion: 1,
      inputId: request.inputId,
      requestId: request.requestId,
      queue: response(state.queue, request.resourceId),
      outcome: state.outcome,
    };
  } catch (cause) {
    throw new QueuedCompactionError('Queue', cause as CommandError);
  }
}
export const agentPrepareWorkspaceQueuedCompaction = prepare;
export const agentReadWorkspaceQueuedCompaction = read;
export const agentSettleWorkspaceQueuedCompaction = settle;
