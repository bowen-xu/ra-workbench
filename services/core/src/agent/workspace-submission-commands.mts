// Original agent/workspace_commands, c54f796: disclosure never grants execution.
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { SubmissionInputSerde, type SubmissionInput, type SubmissionRecord, SubmissionError } from '@research-assistant/agent-core/submission';
import { UserInputSerde, type UserInput } from '@research-assistant/agent-core/user-input';
import { WorkspaceContextRequestSerde, type WorkspaceContextRequest } from './workspace-context.mts';
import { ResourceSerde, type Resource } from './context-session/sources.mts';
import { RetrievalSelectionSerde, type RetrievalSelection } from './retrieval-context.mts';
import { ConfigOverrideSerde, intoPatch, type ConfigOverride } from './config.mts';
import { ModelSelectionSerde, toAgentModelSelection, type ModelSelection, type AgentModelResolver } from './model.mts';
import { WorkspaceSubmissionError, type PreparedWorkspaceSubmission, type WorkspaceSubmissionRequest, type WorkspaceSubmissionService } from './workspace-submission.mts';
import { preparationFailure, prepareStatus, type PrepareCommandError, type PrepareStatusResponse } from './workspace-submission-commands/prepare-status.mts';

export { ConfigOverrideSerde, ModelSelectionSerde };
export type { ConfigOverride, ModelSelection };
export * from './workspace-submission-commands/prepare-status.mts';

export interface PrepareRequest {
  conversationId: string;
  requestId: string;
  text: string;
  userInput: readonly UserInput[];
  context: WorkspaceContextRequest;
  resources: readonly Resource[];
  retrieval: RetrievalSelection | null;
  model: ModelSelection | null;
  sessionConfig: ConfigOverride | null;
  turnConfig: ConfigOverride | null;
}
export const PrepareRequestSerde = defineSerde<PrepareRequest>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    conversationId: { shape: { kind: 'uuid' } },
    requestId: { shape: { kind: 'uuid' } },
    text: { shape: { kind: 'string' } },
    userInput: { shape: { kind: 'array', item: UserInputSerde.shape }, default: [] },
    context: { shape: WorkspaceContextRequestSerde.shape },
    resources: { shape: { kind: 'array', item: ResourceSerde.shape }, default: [] },
    retrieval: { shape: { kind: 'option', item: RetrievalSelectionSerde.shape }, default: null },
    model: { shape: { kind: 'option', item: { kind: 'ref', resolve: () => ModelSelectionSerde.shape } } },
    sessionConfig: {
      shape: { kind: 'option', item: { kind: 'ref', resolve: () => ConfigOverrideSerde.shape } },
      default: null,
    },
    turnConfig: {
      shape: { kind: 'option', item: { kind: 'ref', resolve: () => ConfigOverrideSerde.shape } },
      default: null,
    },
  },
});

export function intoSubmissionRequest(value: PrepareRequest): WorkspaceSubmissionRequest {
  return {
    conversationId: value.conversationId,
    requestId: value.requestId,
    text: value.text,
    userInput: [...value.userInput],
    context: value.context,
    resources: [...value.resources],
    retrieval: value.retrieval,
    model: value.model === null ? null : toAgentModelSelection(value.model),
    sessionConfig: value.sessionConfig === null ? null : intoPatch(value.sessionConfig),
    turnConfig: value.turnConfig === null ? null : intoPatch(value.turnConfig),
  };
}

export interface RestoreRequest {
  conversationId: string;
  requestId: string;
  resourceId: string;
}
export const RestoreRequestSerde = defineSerde<RestoreRequest>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    conversationId: { shape: { kind: 'uuid' } },
    requestId: { shape: { kind: 'uuid' } },
    resourceId: { shape: { kind: 'uuid' } },
  },
});

export class SubmissionPreview {
  readonly schemaVersion = 1;
  constructor(readonly conversationId: string, readonly requestId: string, readonly resourceId: string, readonly turnId: string, readonly contextSnapshotId: string, readonly input: SubmissionInput) { }
  static fromPrepared(value: PreparedWorkspaceSubmission, resourceId: string): SubmissionPreview {
    return this.fromRecord(value.record, resourceId);
  }
  static fromRecord(record: SubmissionRecord, resourceId: string): SubmissionPreview {
    return new SubmissionPreview(record.conversation_id, record.request_id, resourceId, record.turn_id, record.context_snapshot_id, record.input);
  }
}
export const SubmissionPreviewSerde = defineSerde<SubmissionPreview>({
  kind: 'struct',
  denyUnknown: false,
  fields: {
    schemaVersion: { shape: { kind: 'u8' } },
    conversationId: { shape: { kind: 'uuid' } },
    requestId: { shape: { kind: 'uuid' } },
    resourceId: { shape: { kind: 'uuid' } },
    turnId: { shape: { kind: 'uuid' } },
    contextSnapshotId: { shape: { kind: 'uuid' } },
    input: { shape: SubmissionInputSerde.shape },
  },
});

export class PreviewError extends Error {
  constructor(readonly kind: 'Unbound' | 'InvalidInput' | 'Conflict' | 'NotFound' | 'ContextUnavailable' | 'ContextBudget' | 'ModelUnavailable' | 'Unavailable') {
    super(kind);
  }
  static from(value: unknown): PreviewError {
    if (!(value instanceof WorkspaceSubmissionError))
      throw value;
    if (value.kind === 'Unbound')
      return new PreviewError('Unbound');
    if (value.kind === 'Input' && value.original instanceof SubmissionError) {
      if (['InvalidInput', 'Conflict', 'NotFound'].includes(value.original.code)) {
        return new PreviewError(value.original.code as 'InvalidInput' | 'Conflict' | 'NotFound');
      }
    }
    if (value.kind === 'Context') {
      switch (value.original) {
        case 'invalidInput': return new PreviewError('InvalidInput');
        case 'conflict': return new PreviewError('Conflict');
        case 'budget': return new PreviewError('ContextBudget');
        case 'unavailable': return new PreviewError('ContextUnavailable');
      }
    }
    return new PreviewError(value.kind === 'Model' ? 'ModelUnavailable' : 'Unavailable');
  }
  toJSON(): string {
    return this.kind.slice(0, 1).toLowerCase() + this.kind.slice(1);
  }
}
export const PreviewErrorSerde = defineSerde<PreviewError>({
  kind: 'custom',
  read() {
    throw new Error('preview error is serialize-only');
  },
  write(value) {
    return (value as PreviewError).toJSON();
  },
});

export async function prepare(service: WorkspaceSubmissionService, models: AgentModelResolver, request: PrepareRequest): Promise<SubmissionPreview> {
  let prepared;
  try {
    prepared = await service.preparePreview(models, intoSubmissionRequest(request), null);
  } catch (cause) {
    throw preparationFailure(request, cause as WorkspaceSubmissionError);
  }
  return SubmissionPreview.fromRecord(prepared, request.context.resourceId);
}

export async function restore(service: WorkspaceSubmissionService, models: AgentModelResolver, request: RestoreRequest): Promise<SubmissionPreview> {
  try {
    return SubmissionPreview.fromPrepared(await service.restore(models, {
      conversation_id: request.conversationId,
      request_id: request.requestId,
      resource_id: request.resourceId,
    }), request.resourceId);
  } catch (cause) {
    throw PreviewError.from(cause as WorkspaceSubmissionError);
  }
}
export const agentPrepareWorkspaceSubmission = prepare;
export const agentReadWorkspaceSubmissionPrepareStatus = prepareStatus;
export const agentRestoreWorkspaceSubmission = restore;
