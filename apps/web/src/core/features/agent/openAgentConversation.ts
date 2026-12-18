import {
  OPEN_AGENT_CONVERSATION,
  agentEventBus,
  type OpenAgentConversation,
} from "./bus/agentEventBus";

export { OPEN_AGENT_CONVERSATION, type OpenAgentConversation };

export function openAgentConversation(id: string): Promise<void> {
  return agentEventBus.requestOpenConversation(id);
}
