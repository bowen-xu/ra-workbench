import { decodeAgentHostResources, type AgentResourceScope } from "@research-assistant/core/agent";
import { createAgentSkillCatalogGateway } from "@research-assistant/data/agent";

import type { AgentMcpServerSummary } from "../../contracts/agentExtensions";
import { invokeAgent, runtimeAgentGateway } from "./transport";

export type { AgentMcpServerSummary } from "../../contracts/agentExtensions";

/** Native-only MCP approval boundary; secrets and process configuration stay native. */
export const agentMcpGateway = runtimeAgentGateway("agentMcpGateway", {
  list: () => invokeAgent("agent_list_mcp_servers", {}) as Promise<AgentMcpServerSummary[]>,
  install: (approvedServerIds: readonly string[]) =>
    invokeAgent("agent_install_mcp_runtime", { request: { approvedServerIds } }),
  revoke: (serverId: string) => invokeAgent("agent_revoke_mcp_server", { serverId }),
});

export const agentSkillCatalogGateway = runtimeAgentGateway(
  "agentSkillCatalogGateway",
  createAgentSkillCatalogGateway(invokeAgent),
);

export async function agentHostResourceGateway(scope: AgentResourceScope) {
  return decodeAgentHostResources(
    await invokeAgent("agent_list_host_resources", { request: scope }),
  );
}
