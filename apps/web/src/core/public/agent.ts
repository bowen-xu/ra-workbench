/** Narrow existing Agent services. Registration/profile APIs remain a later work package. */
export { agentSessionGateway, agentTurnGateway, agentTaskObservationGateway } from "../services/agentGateway";
export type { AgentSessionGateway, AgentTurnGateway, AgentTaskObservationGateway } from "@research-assistant/data/agent";
export { agentCatalogGateway, agentSubtaskGateway, agentArchiveGateway, agentMetadataGateway, agentCreationGateway, agentInputQueueGateway, agentSteeringGateway, invokeAgentCommand, createRuntimeAgentGateway, resolveRuntimeAgentGateway, invokePlatformCommand, listenPlatformEvent } from "../services/agentGateway";
export {
  agentConversationBootstrapGateway,
  agentGoalGateway,
  agentWebAccessGateway,
  agentPluginToolApprovalGateway,
  type AgentConversationBootstrap,
  type AgentConversationGoalAction,
  type AgentConversationGoalHistoryRecord,
  type AgentConversationGoalPolicy,
  type AgentConversationGoalRecord,
  type AgentConversationGoalStatus,
  type AgentSetConversationGoalRequest,
  type AgentWebAccessPolicy,
  type ConversationWebAccessMode,
  type PluginToolApprovalDecision,
  type PluginToolApprovalGateway,
  type PluginToolApprovalRequest,
} from "../services/agentResourceManagementGateway";
