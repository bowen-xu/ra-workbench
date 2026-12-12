// Original note_queue_start.rs, c54f796: ordinary start cannot bypass retained queue provenance.
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { ModelIdentitySerde, type ModelIdentity } from '@research-assistant/agent-core/protocol';
import type { AppStore } from '../storage/index.mts';
import type { AgentModelResolver } from './model.mts';
import { AgentExecutionModeSerde, type AgentExecutionMode } from './execution-profile.mts';
import { Scope, ScopeSerde } from './note-scope.mts';
import { ConfirmationSerde, type Confirmation } from './queue-contract.mts';
import { startSelectedInQueue } from './note-start.mts';
import type { AgentSessionService } from './service.mts';
import { StartResponse } from './submission-response.mts';

export type { Confirmation };

export interface StartRequest {
  conversationId: string;
  requestId: string;
  scope: Scope;
  contextSnapshotId: string;
  model: ModelIdentity;
  mode: AgentExecutionMode;
  queue: Confirmation;
}
export const StartRequestSerde = defineSerde<StartRequest>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    conversationId: { shape: { kind: 'uuid' } },
    requestId: { shape: { kind: 'uuid' } },
    scope: { shape: ScopeSerde.shape },
    contextSnapshotId: { shape: { kind: 'uuid' } },
    model: { shape: ModelIdentitySerde.shape },
    mode: { shape: AgentExecutionModeSerde.shape },
    queue: { shape: ConfirmationSerde.shape },
  },
});
export const agentStartNoteQueuedSubmission = (store: AppStore, models: AgentModelResolver, sessions: AgentSessionService, request: StartRequest): Promise<StartResponse> => start(store, models, sessions, request);

export async function start(store: AppStore, models: AgentModelResolver, sessions: AgentSessionService, request: StartRequest): Promise<StartResponse> {
  const receipt = {
    conversationId: request.conversationId,
    requestId: request.requestId,
    resource: Scope.resource(request.scope),
  };
  const admitted = await startSelectedInQueue(store, models, sessions, {
    receipt,
    contextSnapshotId: request.contextSnapshotId,
    model: request.model,
    mode: request.mode,
    callLimits: null,
  }, request.queue);
  return StartResponse.fromAdmission(receipt.conversationId, receipt.requestId, admitted);
}
