// Original workspace_start/status.rs: historical facts require no current credentials.
import { rustTrim } from '@research-assistant/agent-core/primitives';
import { defineSerde, type Serde } from '@research-assistant/workbench-backend-sdk/serde';
import { SqlImmediateDiagnosticSerde, type SqlImmediateDiagnostic } from '../../data-interface/sql-immediate/types.mts';
import type { Intent } from '../repository/workspace-start-inspection.mts';
import type { WorkspaceSubmissionService } from '../workspace-submission.mts';
import { SubmissionPreview, SubmissionPreviewSerde } from '../workspace-submission-commands.mts';
import { StartResponse, StartResponseSerde } from '../submission-response.mts';
import { StartError, type StartRequest } from '../workspace-start.mts';
import { CompactionCommandError, isWorkspaceHost, type StartRequest as CompactionStartRequest } from '../compaction-commands.mts';

export interface StartStatusResponse<T> {
  schemaVersion: number;
  intent: T;
  status: Status;
}
export type Status = {
  type: 'started';
  result: StartResponse;
} | {
  type: 'prepared';
  preview: SubmissionPreview;
} | {
  type: 'notFound';
} | {
  type: 'unconfirmed';
  detail: SqlImmediateDiagnostic;
};

export function startStatusResponseSerde<T>(intentSerde: Serde<T>): Serde<StartStatusResponse<T>> {
  return defineSerde<StartStatusResponse<T>>({
    kind: 'transform',
    shape: {
      kind: 'struct',
      denyUnknown: false,
      fields: {
        schemaVersion: { shape: { kind: 'u8' } },
        intent: { shape: intentSerde.shape },
        status: {
          shape: {
            kind: 'enum',
            tag: 'type',
            variants: [
              {
                name: 'started',
                shape: {
                  kind: 'struct',
                  denyUnknown: false,
                  fields: { result: { shape: StartResponseSerde.shape } },
                },
              },
              {
                name: 'prepared',
                shape: {
                  kind: 'struct',
                  denyUnknown: false,
                  fields: { preview: { shape: SubmissionPreviewSerde.shape } },
                },
              },
              {
                name: 'notFound',
                unit: true,
                shape: { kind: 'unit' },
              },
              {
                name: 'unconfirmed',
                shape: {
                  kind: 'struct',
                  denyUnknown: false,
                  fields: { detail: { shape: SqlImmediateDiagnosticSerde.shape } },
                },
              },
            ],
          },
        },
      },
    },
    encode: value => value,
    decode() {
      throw new Error('writing start status is serialize-only');
    },
  });
}

function valid(identity: Intent): boolean {
  return ![
    identity.conversationId,
    identity.resourceId,
    identity.requestId,
    identity.contextSnapshotId,
  ].includes('00000000-0000-0000-0000-000000000000') && (identity.compactRevision === null || identity.compactRevision <= 9007199254740991n) && rustTrim(identity.model.providerId) !== '' && rustTrim(identity.model.modelId) !== '';
}

async function observe(service: WorkspaceSubmissionService, identity: Intent): Promise<Status> {
  const value = await service.inspectWorkspaceStart(identity);
  if (value.kind === 'unconfirmed') {
    return { type: 'unconfirmed', detail: value.detail };
  }
  const fact = value.fact;
  switch (fact.kind) {
    case 'Started': return {
      type: 'started',
      result: new StartResponse(identity.conversationId, identity.requestId, fact.turnId, null, true, fact.outcome),
    };
    case 'Prepared': return {
      type: 'prepared',
      preview: SubmissionPreview.fromRecord(fact.record, identity.resourceId),
    };
    case 'Missing': return { type: 'notFound' };
  }
}

export async function readStartStatus(service: WorkspaceSubmissionService, request: StartRequest): Promise<StartStatusResponse<StartRequest>> {
  const identity: Intent = {
    conversationId: request.conversationId,
    resourceId: request.resourceId,
    requestId: request.requestId,
    contextSnapshotId: request.contextSnapshotId,
    model: structuredClone(request.model),
    compactRevision: null,
  };
  if (!valid(identity))
    throw new StartError('ConfirmationMismatch');
  return {
    schemaVersion: 1,
    status: await observe(service, identity),
    intent: request,
  };
}

export async function readCompactionStartStatus(service: WorkspaceSubmissionService, request: CompactionStartRequest): Promise<StartStatusResponse<CompactionStartRequest>> {
  if (!isWorkspaceHost(request.host)) {
    throw new CompactionCommandError('InvalidInput');
  }
  const identity: Intent = {
    conversationId: request.conversationId,
    resourceId: request.host.resourceId,
    requestId: request.requestId,
    contextSnapshotId: request.contextSnapshotId,
    model: structuredClone(request.model),
    compactRevision: request.expectedRevision,
  };
  if (!valid(identity))
    throw new CompactionCommandError('InvalidInput');
  return {
    schemaVersion: 1,
    status: await observe(service, identity),
    intent: request,
  };
}
