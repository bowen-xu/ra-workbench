// Original agent/workspace_start, c54f796: execution needs reviewed frozen confirmation.
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import type { JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { ModelIdentitySerde, type ModelIdentity } from '@research-assistant/agent-core/protocol';
import { executionProfile, AgentExecutionModeSerde, type AgentExecutionMode } from './execution-profile.mts';
import type { AgentModelResolver } from './model.mts';
import type { AgentSessionService } from './service.mts';
import { PreviewError } from './workspace-submission-commands.mts';
import { WorkspaceStartError, type WorkspaceSubmissionError, type WorkspaceSubmissionService, type WorkspaceSubmissionReceipt } from './workspace-submission.mts';
import { StartResponse } from './submission-response.mts';
import { readStartStatus } from './workspace-start/status.mts';
import { readStatus } from './workspace-start/queued-status.mts';

export { readStartStatus, readCompactionStartStatus, startStatusResponseSerde, type StartStatusResponse } from './workspace-start/status.mts';
export { readStatus, QueuedStartStatusResponseSerde, type QueuedStartStatusResponse } from './workspace-start/queued-status.mts';
export { StartResponse };
export type WorkspaceExecutionMode = AgentExecutionMode;
export const WorkspaceExecutionModeSerde = AgentExecutionModeSerde;

export interface StartRequest {
  conversationId: string;
  requestId: string;
  resourceId: string;
  contextSnapshotId: string;
  model: ModelIdentity;
  mode: WorkspaceExecutionMode;
}
export const StartRequestSerde = defineSerde<StartRequest>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    conversationId: { shape: { kind: 'uuid' } },
    requestId: { shape: { kind: 'uuid' } },
    resourceId: { shape: { kind: 'uuid' } },
    contextSnapshotId: { shape: { kind: 'uuid' } },
    model: { shape: ModelIdentitySerde.shape },
    mode: { shape: AgentExecutionModeSerde.shape },
  },
});

export interface QueuedStartRequest {
  inputId: string;
  expectedRevision: bigint;
  start: StartRequest;
}
export const QueuedStartRequestSerde = defineSerde<QueuedStartRequest>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    inputId: { shape: { kind: 'uuid' } },
    expectedRevision: { shape: { kind: 'u64' } },
    start: { shape: StartRequestSerde.shape },
  },
});

export class StartError extends Error {
  constructor(readonly kind: 'UnsupportedModel' | 'ConfirmationMismatch' | 'Preparation' | 'Unavailable' | 'RecoveryRequired', readonly original: PreviewError | null = null) {
    super(kind, { cause: original });
  }
  toJSON(): JsonValue {
    return {
      code: this.kind.slice(0, 1).toLowerCase() + this.kind.slice(1),
      ...(this.kind === 'Preparation' ? { reason: this.original!.toJSON() } : {}),
    };
  }
}
export const StartErrorSerde = defineSerde<StartError>({
  kind: 'custom',
  read() {
    throw new Error('writing start error is serialize-only');
  },
  write(value) {
    return (value as StartError).toJSON();
  },
});
export const start = (service: WorkspaceSubmissionService, models: AgentModelResolver, sessions: AgentSessionService, request: StartRequest): Promise<StartResponse> => startImpl(service, models, sessions, request, null);

export async function startQueued(service: WorkspaceSubmissionService, models: AgentModelResolver, sessions: AgentSessionService, request: QueuedStartRequest): Promise<StartResponse> {
  if (request.inputId === '00000000-0000-0000-0000-000000000000' || request.expectedRevision >= 9007199254740991n) {
    throw new StartError('ConfirmationMismatch');
  }
  return startImpl(service, models, sessions, request.start, [request.inputId, request.expectedRevision]);
}

async function startImpl(service: WorkspaceSubmissionService, models: AgentModelResolver, sessions: AgentSessionService, request: StartRequest, queue: readonly [string, bigint] | null): Promise<StartResponse> {
  let profile;
  try {
    profile = executionProfile(request.model, request.mode);
  } catch {
    throw new StartError('UnsupportedModel');
  }
  const receipt: WorkspaceSubmissionReceipt = {
    conversation_id: request.conversationId,
    request_id: request.requestId,
    resource_id: request.resourceId,
  };
  let prepared;
  try {
    prepared = await service.restore(models, receipt);
  } catch (cause) {
    throw new StartError('Preparation', PreviewError.from(cause as WorkspaceSubmissionError));
  }
  try {
    profile = profile.withSubmissionCompaction(prepared.record.input);
  } catch {
    throw new StartError('UnsupportedModel');
  }
  if (prepared.record.input.reasoningEffort !== null && !profile.capabilities.reasoningEfforts.includes(prepared.record.input.reasoningEffort)) {
    throw new StartError('UnsupportedModel');
  }
  const confirmation = {
    receipt,
    contextSnapshotId: request.contextSnapshotId,
    model: request.model,
  };
  let admitted;
  try {
    admitted = queue === null ? await service.startConfirmed(sessions, prepared, confirmation, profile) : await service.startQueuedConfirmed(sessions, prepared, confirmation, profile, queue);
  } catch (cause) {
    const error = cause as WorkspaceStartError;
    switch (error.kind) {
      case 'Mismatch': throw new StartError('ConfirmationMismatch');
      case 'Preparation': throw new StartError('Preparation', PreviewError.from(error.original as WorkspaceSubmissionError));
      case 'Run': throw new StartError('RecoveryRequired');
      case 'Model': throw new StartError('Unavailable');
    }
  }
  return StartResponse.fromAdmission(request.conversationId, request.requestId, admitted);
}
export const agentStartWorkspaceSubmission = start;
export const agentReadWorkspaceStartStatus = readStartStatus;
export const agentStartWorkspaceQueuedSubmission = startQueued;
export const agentReadWorkspaceQueuedStartStatus = readStatus;
