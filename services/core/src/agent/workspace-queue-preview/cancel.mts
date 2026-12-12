// Original workspace_queue_preview/cancel.rs: retain complete retirement intent/proof.
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { decodeJsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { CatalogMutationProofDto, CatalogMutationProofDtoSerde } from '../catalog-commands.mts';
import type { CancelPreviewIntent, QueuePreviewRetirement } from '../../data-interface/sql-immediate/preview-cancel/types.mts';
import type { SqlImmediateDiagnostic, SqlImmediateFailure } from '../../data-interface/sql-immediate/types.mts';
import { diagnosticValue } from '../workspace-submission-commands/prepare-status.mts';
import type { WorkspaceSubmissionService } from '../workspace-submission.mts';
import { CommandError, QueueResponseSerde, response, type QueueResponse } from '../workspace-queue.mts';
import { QueuePreviewError } from '../workspace-queue-preview.mts';

export interface CancelRequest {
  conversationId: string;
  resourceId: string;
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
    resourceId: { shape: { kind: 'uuid' } },
    requestId: { shape: { kind: 'uuid' } },
    expectedRevision: { shape: { kind: 'u64' } },
    inputId: { shape: { kind: 'uuid' } },
    previewRequestId: { shape: { kind: 'uuid' } },
  },
});

export function intent(request: CancelRequest): CancelPreviewIntent {
  return {
    conversationId: request.conversationId,
    resourceId: request.resourceId,
    requestId: request.requestId,
    expectedQueueRevision: request.expectedRevision,
    inputId: request.inputId,
    previewRequestId: request.previewRequestId,
  };
}

function error(request: CancelRequest, cause: SqlImmediateFailure): QueuePreviewError {
  return new QueuePreviewError('Storage', {
    conversationId: request.conversationId,
    resourceId: request.resourceId,
    inputId: request.inputId,
    previewRequestId: request.previewRequestId,
    operationId: request.requestId,
    cause,
  });
}
export type CancelStatus = {
  type: 'committed';
  proof: CatalogMutationProofDto;
  queue: QueueResponse;
} | {
  type: 'notFound';
} | {
  type: 'unconfirmed';
  detail: SqlImmediateDiagnostic;
};

export class CancelStatusResponse {
  readonly schemaVersion = 1;
  constructor(readonly intent: CancelRequest, readonly status: CancelStatus) { }
  static committed(value: QueuePreviewRetirement): CancelStatusResponse {
    const original = value.intent;
    return new CancelStatusResponse({
      conversationId: original.conversationId,
      resourceId: original.resourceId,
      requestId: original.requestId,
      expectedRevision: original.expectedQueueRevision,
      inputId: original.inputId,
      previewRequestId: original.previewRequestId,
    }, {
      type: 'committed',
      proof: CatalogMutationProofDto.new({
        operation_id: value.receipt.operationId,
        conversation_id: original.conversationId,
        epoch: value.receipt.epoch,
        sql_fence: value.receipt.sqlFence.position,
        replayed: value.receipt.replayed,
      }, 'agent.queue.preview.cancel'),
      queue: response(value.queue, original.resourceId),
    });
  }
}
export const CancelStatusResponseSerde = defineSerde<CancelStatusResponse>({
  kind: 'custom',
  read() {
    throw new Error('cancel status is serialize-only');
  },
  write(input) {
    const value = input as CancelStatusResponse, status = value.status;
    return {
      schemaVersion: 1n,
      intent: decodeJsonValue(CancelRequestSerde.encode(value.intent)),
      status: status.type === 'committed' ? {
        type: status.type,
        proof: decodeJsonValue(CatalogMutationProofDtoSerde.encode(status.proof)),
        queue: decodeJsonValue(QueueResponseSerde.encode(status.queue)),
      } : status.type === 'unconfirmed' ? { type: status.type, detail: diagnosticValue(status.detail) } : { type: status.type },
    };
  },
});

export async function cancel(service: WorkspaceSubmissionService, request: CancelRequest): Promise<QueueResponse> {
  let queue;
  try {
    queue = await service.cancelQueuePreview(request.resourceId, request.conversationId, request.requestId, request.expectedRevision, request.inputId, request.previewRequestId);
  } catch (cause) {
    throw error(request, cause as SqlImmediateFailure);
  }
  try {
    return response(queue, request.resourceId);
  } catch (cause) {
    throw new QueuePreviewError('Queue', cause as CommandError);
  }
}

export async function cancelStatus(service: WorkspaceSubmissionService, request: CancelRequest): Promise<CancelStatusResponse> {
  let value;
  try {
    value = await service.readQueuePreviewCancelStatus(intent(request));
  } catch (cause) {
    throw error(request, cause as SqlImmediateFailure);
  }
  switch (value.kind) {
    case 'committed': try {
      return CancelStatusResponse.committed({
        intent: intent(request),
        queue: value.queue,
        receipt: value.receipt,
      });
    } catch (cause) {
      throw new QueuePreviewError('Queue', cause as CommandError);
    }
    case 'notFound': return new CancelStatusResponse(request, { type: 'notFound' });
    case 'unconfirmed': return new CancelStatusResponse(request, { type: 'unconfirmed', detail: value.detail });
  }
}
// Same Core bindings used by the original in-module regression tests.
export { error };
