import {
  createAgentArchiveGateway,
  createAgentCatalogGateway,
  createAgentConversationExportGateway,
  createAgentCreationGateway,
  createAgentDeletionBatchGateway,
  createAgentDeletionGateway,
  createAgentForkGateway,
  createAgentForkOriginGateway,
  createAgentMetadataGateway,
  createAgentSearchGateway,
  type AgentCatalogGateway,
} from "@research-assistant/data/agent";

import { hasPlatformCapabilities, invokeAgent, listen, runtimeAgentGateway } from "./transport";

export const agentCatalogGateway: AgentCatalogGateway = runtimeAgentGateway(
  "agentCatalogGateway",
  {
    ...createAgentCatalogGateway(invokeAgent),
    subscribeActivity: async (changed: () => void) =>
      hasPlatformCapabilities()
        ? listen("research-assistant:agent-activity-changed", () => changed())
        : () => {},
  },
);

export const agentForkGateway = runtimeAgentGateway(
  "agentForkGateway",
  createAgentForkGateway(invokeAgent),
);

export const agentForkOriginGateway = runtimeAgentGateway(
  "agentForkOriginGateway",
  createAgentForkOriginGateway(invokeAgent),
);

export const agentDeletionGateway = runtimeAgentGateway(
  "agentDeletionGateway",
  createAgentDeletionGateway(invokeAgent),
);

export const agentDeletionBatchGateway = runtimeAgentGateway(
  "agentDeletionBatchGateway",
  createAgentDeletionBatchGateway(invokeAgent),
);

export const agentSearchGateway = runtimeAgentGateway(
  "agentSearchGateway",
  createAgentSearchGateway(invokeAgent),
);

export const agentCreationGateway = runtimeAgentGateway(
  "agentCreationGateway",
  createAgentCreationGateway(invokeAgent),
);

export const agentMetadataGateway = runtimeAgentGateway(
  "agentMetadataGateway",
  createAgentMetadataGateway(invokeAgent),
);

export const agentArchiveGateway = runtimeAgentGateway(
  "agentArchiveGateway",
  createAgentArchiveGateway(invokeAgent),
);

export const agentConversationExportGateway = runtimeAgentGateway(
  "agentConversationExportGateway",
  createAgentConversationExportGateway(invokeAgent),
);
