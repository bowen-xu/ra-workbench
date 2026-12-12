// Original workspace_queue_preview/prepare.rs: decode first, freeze the complete normalized request.
import { defineSerde, writeShape } from '@research-assistant/workbench-backend-sdk/serde';
import { decodeJsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { AgentModelResolver } from '../model.mts';
import { PrepareRequestSerde, PreviewError, SubmissionPreview, intoSubmissionRequest, type PrepareRequest } from '../workspace-submission-commands.mts';
import { WorkspaceFailure, WorkspaceStorageError, WorkspaceQueuePreviewError, type WorkspaceSubmissionError, type WorkspaceSubmissionService } from '../workspace-submission.mts';
import { CatalogMutationProofDto, CatalogMutationProofDtoSerde } from '../catalog-commands.mts';
import { diagnosticValue } from '../workspace-submission-commands/prepare-status.mts';
import { QueuePreviewError, QueuePreviewResponseSerde, type QueuePreviewResponse } from '../workspace-queue-preview.mts';
import { CommandError, response } from '../workspace-queue.mts';
import type { QueuePreviewPrepareIntent, QueuePreviewPrepared } from '../../data-interface/sql-immediate/preview-prepare.mts';
import type { SqlImmediateDiagnostic, SqlImmediateFailure } from '../../data-interface/sql-immediate/types.mts';

export interface QueuePreviewRequest {
  inputId: string;
  expectedRevision: bigint;
  submission: PrepareRequest;
}
export const QueuePreviewRequestSerde = defineSerde<QueuePreviewRequest>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    inputId: { shape: { kind: 'uuid' } },
    expectedRevision: { shape: { kind: 'u64' } },
    submission: { shape: { kind: 'ref', resolve: () => PrepareRequestSerde.shape } },
  },
});

export function intent(request: QueuePreviewRequest): QueuePreviewPrepareIntent {
  if (request.expectedRevision >= 9007199254740991n || request.inputId === '00000000-0000-0000-0000-000000000000') {
    throw new QueuePreviewError('Invalid');
  }
  let requestJson;
  try {
    requestJson = decodeJsonValue(QueuePreviewRequestSerde.encode(request));
  } catch {
    throw new QueuePreviewError('Invalid');
  }
  return {
    conversationId: request.submission.conversationId,
    resourceId: request.submission.context.resourceId,
    inputId: request.inputId,
    requestId: request.submission.requestId,
    expectedQueueRevision: request.expectedRevision,
    requestJson,
  };
}

function sourceError(request: QueuePreviewRequest, original: WorkspaceSubmissionError): QueuePreviewError {
  const [cause, source] = original.splitSource();
  const error = cause.kind === 'Storage' ? storageError(request, (cause.original as WorkspaceStorageError).intoInner()) : new QueuePreviewError('Preparation', PreviewError.from(cause));
  return source === null ? error : new QueuePreviewError('Sourced', new WorkspaceFailure(error, source, request.submission.conversationId, request.submission.context.resourceId, request.submission.requestId, request.inputId));
}

function storageError(request: QueuePreviewRequest, cause: SqlImmediateFailure): QueuePreviewError {
  return new QueuePreviewError('Storage', {
    conversationId: request.submission.conversationId,
    resourceId: request.submission.context.resourceId,
    inputId: request.inputId,
    previewRequestId: request.submission.requestId,
    operationId: request.submission.requestId,
    cause,
  });
}
export type PrepareStatus = {
  type: 'committed';
  proof: CatalogMutationProofDto;
  result: QueuePreviewResponse;
} | {
  type: 'notFound';
} | {
  type: 'unconfirmed';
  detail: SqlImmediateDiagnostic;
};

export interface PrepareStatusResponse {
  schemaVersion: number;
  intent: QueuePreviewRequest;
  status: PrepareStatus;
}
export const PrepareStatusResponseSerde = defineSerde<PrepareStatusResponse>({
  kind: 'custom',
  read() {
    throw new Error('queue prepare status is serialize-only');
  },
  write(input) {
    const value = input as PrepareStatusResponse, status = value.status;
    return {
      schemaVersion: writeShape({ kind: 'u8' }, value.schemaVersion),
      intent: decodeJsonValue(QueuePreviewRequestSerde.encode(value.intent)),
      status: status.type === 'committed' ? {
        type: status.type,
        proof: decodeJsonValue(CatalogMutationProofDtoSerde.encode(status.proof)),
        result: decodeJsonValue(QueuePreviewResponseSerde.encode(status.result)),
      } : status.type === 'unconfirmed' ? { type: status.type, detail: diagnosticValue(status.detail) } : { type: status.type },
    };
  },
});

function responseFromPrepared(request: QueuePreviewRequest, value: QueuePreviewPrepared): QueuePreviewResponse {
  try {
    return {
      schemaVersion: 1,
      inputId: request.inputId,
      preview: SubmissionPreview.fromRecord(value.record, request.submission.context.resourceId),
      queue: response(value.queue, request.submission.context.resourceId),
    };
  } catch (cause) {
    throw new QueuePreviewError('Queue', cause as CommandError);
  }
}

export async function prepare(service: WorkspaceSubmissionService, models: AgentModelResolver, request: QueuePreviewRequest): Promise<QueuePreviewResponse> {
  const identity = intent(request);
  let state;
  try {
    state = await service.prepareQueuePreview(models, identity, intoSubmissionRequest(request.submission));
  } catch (cause) {
    const error = cause as WorkspaceQueuePreviewError;
    throw error.kind === 'Writing' ? sourceError(request, error.original as WorkspaceSubmissionError) : storageError(request, error.original as SqlImmediateFailure);
  }
  return responseFromPrepared(request, state);
}

export async function prepareStatus(service: WorkspaceSubmissionService, request: QueuePreviewRequest): Promise<PrepareStatusResponse> {
  const identity = intent(request);
  let value;
  try {
    value = await service.readQueuePreviewPrepareStatus(identity);
  } catch (cause) {
    throw storageError(request, cause as SqlImmediateFailure);
  }
  const status: PrepareStatus = value.kind === 'committed' ? {
    type: 'committed',
    proof: CatalogMutationProofDto.new({
      operation_id: value.receipt.operationId,
      conversation_id: request.submission.conversationId,
      epoch: value.receipt.epoch,
      sql_fence: value.receipt.sqlFence.position,
      replayed: value.receipt.replayed,
    }, 'agent.queue.preview.prepare'),
    result: responseFromPrepared(request, value.state),
  } : value.kind === 'notFound' ? { type: 'notFound' } : { type: 'unconfirmed', detail: value.detail };
  return {
    schemaVersion: 1,
    intent: request,
    status,
  };
}
// Same Core bindings used by the original in-module regression tests.
export { storageError, sourceError };
