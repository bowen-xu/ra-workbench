// Original workspace_start/queued_status.rs: observing frozen admission never starts a task.
import type { SqlImmediateDiagnostic } from '../../data-interface/sql-immediate/types.mts';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { decodeJsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { QueueStartIntent } from '../repository/input-queue/start-inspection.mts';
import type { WorkspaceSubmissionService } from '../workspace-submission.mts';
import { SubmissionPreview, SubmissionPreviewSerde } from '../workspace-submission-commands.mts';
import { diagnosticValue } from '../workspace-submission-commands/prepare-status.mts';
import { StartResponse, StartResponseSerde } from '../submission-response.mts';
import { StartError, QueuedStartRequestSerde, type QueuedStartRequest } from '../workspace-start.mts';

export interface QueuedStartStatusResponse {
  schemaVersion: number;
  intent: QueuedStartRequest;
  status: Status;
}
export type Status = {
  type: 'prepared' | 'admitted';
  preview: SubmissionPreview;
} | {
  type: 'started';
  result: StartResponse;
} | {
  type: 'notFound';
} | {
  type: 'unconfirmed';
  detail: SqlImmediateDiagnostic;
};
export const QueuedStartStatusResponseSerde = defineSerde<QueuedStartStatusResponse>({
  kind: 'custom',
  read() {
    throw new Error('queued start status is serialize-only');
  },
  write(input) {
    const value = input as QueuedStartStatusResponse;
    const status = value.status;
    return {
      schemaVersion: value.schemaVersion,
      intent: decodeJsonValue(QueuedStartRequestSerde.encode(value.intent)),
      status: status.type === 'started' ? {
        type: status.type,
        result: decodeJsonValue(StartResponseSerde.encode(status.result)),
      } : status.type === 'prepared' || status.type === 'admitted' ? {
        type: status.type,
        preview: decodeJsonValue(SubmissionPreviewSerde.encode(status.preview)),
      } : status.type === 'unconfirmed' ? { type: status.type, detail: diagnosticValue(status.detail) } : { type: status.type },
    };
  },
});

export function inspection(request: QueuedStartRequest): QueueStartIntent {
  if ([
    request.inputId,
    request.start.conversationId,
    request.start.resourceId,
    request.start.requestId,
    request.start.contextSnapshotId,
  ].includes('00000000-0000-0000-0000-000000000000') || request.expectedRevision >= 9007199254740991n) {
    throw new StartError('ConfirmationMismatch');
  }
  return {
    inputId: request.inputId,
    expectedRevision: request.expectedRevision,
    conversationId: request.start.conversationId,
    resourceId: request.start.resourceId,
    requestId: request.start.requestId,
    contextSnapshotId: request.start.contextSnapshotId,
    model: structuredClone(request.start.model),
    mode: request.start.mode,
  };
}

export async function readStatus(service: WorkspaceSubmissionService, request: QueuedStartRequest): Promise<QueuedStartStatusResponse> {
  const observed = await service.inspectQueuedStart(inspection(request));
  let status: Status;
  if (observed.kind === 'unconfirmed') {
    status = { type: 'unconfirmed', detail: observed.detail };
  } else {
    const fact = observed.fact;
    switch (fact.kind) {
      case 'Prepared':
        status = {
          type: 'prepared',
          preview: SubmissionPreview.fromRecord(fact.record, request.start.resourceId),
        };
        break;
      case 'Admitted':
        status = {
          type: 'admitted',
          preview: SubmissionPreview.fromRecord(fact.record, request.start.resourceId),
        };
        break;
      case 'Started':
        status = {
          type: 'started',
          result: new StartResponse(request.start.conversationId, request.start.requestId, fact.turnId, null, true, fact.outcome),
        };
        break;
      case 'Missing':
        status = { type: 'notFound' };
        break;
    }
  }
  return {
    schemaVersion: 1,
    intent: request,
    status,
  };
}
