/** Narrow existing Agent services. Registration/profile APIs remain a later work package. */
export { agentSessionGateway, agentTurnGateway, agentTaskObservationGateway } from "../services/agentGateway";
export type { AgentSessionGateway, AgentTurnGateway, AgentTaskObservationGateway } from "@research-assistant/data/agent";
export { agentCatalogGateway, agentSubtaskGateway, agentArchiveGateway, agentMetadataGateway, agentCreationGateway, agentCompactionGateway, agentInputQueueGateway, agentInputQueuePreviewGateway, agentSubmissionGateway, agentSteeringRecoveryGateway, agentQueueAdmissionsGateway, agentSteeringGateway, invokeAgentCommand, createRuntimeAgentGateway, resolveRuntimeAgentGateway, invokePlatformCommand, listenPlatformEvent } from "../services/agentGateway";
