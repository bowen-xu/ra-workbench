import {
  createAgentChildCreationStatusGateway,
  createAgentChildSpawnGateway,
  createAgentInputQueueGateway,
  createAgentSessionGateway,
  createAgentSteeringGateway,
  createAgentSubtaskGateway,
  createAgentTaskObservationGateway,
  createAgentTurnGateway,
  type AgentSubtaskGateway,
} from "@research-assistant/data/agent";

import { hasPlatformCapabilities, invokeAgent, listen, runtimeAgentGateway } from "./transport";

export const agentSessionGateway = runtimeAgentGateway(
  "agentSessionGateway",
  createAgentSessionGateway(invokeAgent),
);

export const agentTurnGateway = runtimeAgentGateway(
  "agentTurnGateway",
  createAgentTurnGateway(invokeAgent),
);

export const agentTaskObservationGateway = runtimeAgentGateway(
  "agentTaskObservationGateway",
  createAgentTaskObservationGateway(invokeAgent),
);

export const agentSteeringGateway = runtimeAgentGateway(
  "agentSteeringGateway",
  createAgentSteeringGateway(invokeAgent),
);

export const agentInputQueueGateway = runtimeAgentGateway(
  "agentInputQueueGateway",
  createAgentInputQueueGateway(invokeAgent),
);

export const agentSubtaskGateway: AgentSubtaskGateway = runtimeAgentGateway(
  "agentSubtaskGateway",
  {
    ...createAgentSubtaskGateway(invokeAgent),
    subscribe: async (parentConversationId: string, changed: () => void) =>
      hasPlatformCapabilities()
        ? listen<{ parentConversationId?: string }>(
            "research-assistant:agent-subtasks-changed",
            event => {
              if (
                !event.payload.parentConversationId ||
                event.payload.parentConversationId === parentConversationId
              ) {
                changed();
              }
            },
          )
        : () => {},
  },
);

export const agentChildSpawnGateway = runtimeAgentGateway(
  "agentChildSpawnGateway",
  createAgentChildSpawnGateway(invokeAgent),
);

export const agentChildCreationStatusGateway = runtimeAgentGateway(
  "agentChildCreationStatusGateway",
  createAgentChildCreationStatusGateway(invokeAgent),
);
