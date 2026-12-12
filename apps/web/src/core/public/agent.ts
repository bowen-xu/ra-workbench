/** Narrow existing Agent services. Registration/profile APIs remain a later work package. */
export { agentSessionGateway, agentTurnGateway, agentTaskObservationGateway } from "../services/agentGateway";
export type { AgentSessionGateway, AgentTurnGateway, AgentTaskObservationGateway } from "@research-assistant/data/agent";
export { agentCatalogGateway, agentSubtaskGateway, agentArchiveGateway, agentMetadataGateway, agentCreationGateway, agentInputQueueGateway, agentSteeringGateway, invokeAgentCommand, createRuntimeAgentGateway, resolveRuntimeAgentGateway, invokePlatformCommand, listenPlatformEvent } from "../services/agentGateway";
export { agentWebAccessGateway, type AgentWebAccessPolicy, type ConversationWebAccessMode } from "../services/agentResourceManagementGateway";
