// Original core/agent/context_usage_commands.rs, c54f796. Observes usage without creating a request.
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { ModelIdentitySerde, type ModelIdentity } from '@research-assistant/agent-core/protocol';
import type { ConversationId } from '@research-assistant/agent-core/conversation';
import type { AgentSessionService } from './service.mts';
import { SessionCommandError } from './session-commands.mts';

export interface WindowUsageRequest {
  conversationId: string;
  model: ModelIdentity;
}
export const WindowUsageRequestSerde = defineSerde<WindowUsageRequest>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    conversationId: { shape: { kind: 'uuid' } },
    model: { shape: ModelIdentitySerde.shape },
  },
});

export async function agentReadContextUsage(service: AgentSessionService, request: WindowUsageRequest) {
  try {
    return await service.contextUsage(request.conversationId as ConversationId, request.model);
  } catch (cause) {
    throw SessionCommandError.from(cause);
  }
}
