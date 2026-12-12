// Original reading_note_start.rs, c54f796: confirmation forwards to the unique Note runner owner.
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { ModelIdentitySerde, type ModelIdentity } from '@research-assistant/agent-core/protocol';
import type { AppStore } from '../storage/index.mts';
import { AgentExecutionModeSerde, type AgentExecutionMode } from './execution-profile.mts';
import type { AgentModelResolver } from './model.mts';
import type { AgentSessionService, SubmissionAdmission } from './service.mts';
import { startSelected, type SelectedStartRequest } from './note-start.mts';
import { Resource } from './note-submission/source.mts';
import { StartResponse } from './submission-response.mts';

export interface StartRequest {
  conversationId: string;
  requestId: string;
  readingNoteId: string;
  contextSnapshotId: string;
  model: ModelIdentity;
  mode: AgentExecutionMode;
}
export const StartRequestSerde = defineSerde<StartRequest>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    conversationId: { shape: { kind: 'uuid' } },
    requestId: { shape: { kind: 'uuid' } },
    readingNoteId: { shape: { kind: 'uuid' } },
    contextSnapshotId: { shape: { kind: 'uuid' } },
    model: { shape: ModelIdentitySerde.shape },
    mode: { shape: AgentExecutionModeSerde.shape },
  },
});

export function intoSelected(request: StartRequest): SelectedStartRequest {
  return {
    receipt: {
      conversationId: request.conversationId,
      requestId: request.requestId,
      resource: Resource.Reading(request.readingNoteId),
    },
    contextSnapshotId: request.contextSnapshotId,
    model: request.model,
    mode: request.mode,
    callLimits: null,
  };
}
export const start = (store: AppStore, models: AgentModelResolver, sessions: AgentSessionService, request: StartRequest): Promise<SubmissionAdmission> => startSelected(store, models, sessions, intoSelected(request));
export const startBounded = (store: AppStore, models: AgentModelResolver, sessions: AgentSessionService, request: StartRequest, modelCalls: bigint, toolCalls: bigint): Promise<SubmissionAdmission> => startSelected(store, models, sessions, { ...intoSelected(request), callLimits: [modelCalls, toolCalls] });

export async function agentStartLinkedNoteSubmission(store: AppStore, models: AgentModelResolver, sessions: AgentSessionService, request: StartRequest): Promise<StartResponse> {
  return StartResponse.fromAdmission(request.conversationId, request.requestId, await start(store, models, sessions, request));
}
