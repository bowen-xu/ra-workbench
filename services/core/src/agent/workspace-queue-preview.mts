import { isJsonObject } from '@research-assistant/agent-core/primitives';
import { SqlImmediateFailureSerde } from '../data-interface/sql-immediate/types.mts';
// Original workspace_queue_preview: queue preview carries no execution authority.
import { defineSerde, writeShape } from '@research-assistant/workbench-backend-sdk/serde';
import { decodeJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { PreviewError, SubmissionPreview, SubmissionPreviewSerde } from './workspace-submission-commands.mts';
import { CommandError, QueueResponseSerde, response, type QueueResponse, type ReadRequest } from './workspace-queue.mts';
import type { WorkspaceSubmissionService, WorkspaceFailure } from './workspace-submission.mts';
import { WorkspacePreparationDiagnosticSerde } from './workspace-submission/diagnostics.mts';
import type { SqlImmediateFailure } from '../data-interface/sql-immediate/types.mts';
import { cancel, cancelStatus } from './workspace-queue-preview/cancel.mts';
import { prepare, prepareStatus } from './workspace-queue-preview/prepare.mts';

export { cancel, cancelStatus, CancelRequestSerde, CancelStatusResponse, CancelStatusResponseSerde, type CancelRequest, type CancelStatus } from './workspace-queue-preview/cancel.mts';
export { prepare, prepareStatus, QueuePreviewRequestSerde, PrepareStatusResponseSerde, type QueuePreviewRequest, type PrepareStatusResponse, type PrepareStatus } from './workspace-queue-preview/prepare.mts';

export interface QueuePreviewResponse {
  schemaVersion: number;
  inputId: string;
  preview: SubmissionPreview;
  queue: QueueResponse;
}
export const QueuePreviewResponseSerde = defineSerde<QueuePreviewResponse>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    schemaVersion: { shape: { kind: 'u8' } },
    inputId: { shape: { kind: 'uuid' } },
    preview: { shape: { kind: 'ref', resolve: () => SubmissionPreviewSerde.shape } },
    queue: { shape: { kind: 'ref', resolve: () => QueueResponseSerde.shape } },
  },
});

export interface QueueStorageFailure {
  conversationId: string;
  resourceId: string;
  inputId: string;
  previewRequestId: string;
  operationId: string;
  cause: SqlImmediateFailure;
}

export class QueuePreviewError extends Error {
  constructor(readonly kind: 'Invalid' | 'Preparation' | 'Queue' | 'Storage' | 'Sourced', readonly original: PreviewError | CommandError | QueueStorageFailure | WorkspaceFailure<QueuePreviewError> | null = null) {
    super(kind, { cause: original });
  }
  toJSON(): JsonValue {
    if (this.kind === 'Sourced') {
      return (this.original as WorkspaceFailure<QueuePreviewError>).toValue(QueuePreviewErrorSerde, WorkspacePreparationDiagnosticSerde);
    }
    if (this.kind === 'Invalid')
      return { code: 'invalid' };
    if (this.kind === 'Storage') {
      const value = this.original as QueueStorageFailure;
      return {
        code: 'storage',
        reason: {
          conversationId: value.conversationId,
          resourceId: value.resourceId,
          inputId: value.inputId,
          previewRequestId: value.previewRequestId,
          operationId: value.operationId,
          ...value.cause.toJSON(),
        },
      };
    }
    return {
      code: this.kind === 'Preparation' ? 'preparation' : 'queue',
      reason: (this.original as PreviewError | CommandError).toJSON(),
    };
  }
}
export const QueuePreviewErrorSerde = defineSerde<QueuePreviewError>({
  kind: 'custom',
  read() {
    throw new Error('queue preview error is serialize-only');
  },
  write(value) {
    const error = value as QueuePreviewError;
    if (error.kind === 'Storage') {
      const { cause, ...identities } = error.original as QueueStorageFailure;
      return { code: 'storage', reason: { ...identities, ...sqlFailureValue(cause) } };
    }
    return error.toJSON();
  },
});

export async function readPending(service: WorkspaceSubmissionService, request: ReadRequest): Promise<QueuePreviewResponse | null> {
  if ([request.resourceId, request.conversationId].includes('00000000-0000-0000-0000-000000000000')) {
    throw new QueuePreviewError('Invalid');
  }
  let saved;
  try {
    saved = await service.readPendingQueuePreview(request.resourceId, request.conversationId);
  } catch (cause) {
    throw new QueuePreviewError('Queue', CommandError.from(cause));
  }
  if (saved === null)
    return null;
  const [record, queue] = saved, inputId = queue.preparing();
  if (inputId === null) {
    throw new QueuePreviewError('Queue', new CommandError('Corrupt'));
  }
  try {
    return {
      schemaVersion: 1,
      inputId,
      preview: SubmissionPreview.fromRecord(record, request.resourceId),
      queue: response(queue, request.resourceId),
    };
  } catch (cause) {
    throw new QueuePreviewError('Queue', cause as CommandError);
  }
}
export const agentCancelWorkspaceQueuePreview = cancel;
export const agentReadWorkspaceQueuePreviewCancelStatus = cancelStatus;
export const agentReadPendingWorkspaceQueuePreview = readPending;
export const agentPrepareWorkspaceQueuePreview = prepare;
export const agentReadWorkspaceQueuePreviewPrepareStatus = prepareStatus;

function sqlFailureValue(cause: SqlImmediateFailure): Record<string, JsonValue> {
  const value = writeShape(SqlImmediateFailureSerde.shape, cause);
  if (!isJsonObject(value))
    throw new TypeError('SQL failure object required');
  return value;
}
