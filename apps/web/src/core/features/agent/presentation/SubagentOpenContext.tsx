import type { AgentChildTaskSummary } from "@research-assistant/core/agent";
import { createContext, useContext } from "react";

export type OpenSubagentHandler = ((childConversationId: string) => void) | undefined;
export type SubagentStatus = AgentChildTaskSummary["status"];

export interface SubagentContextValue {
  readonly onOpen?: OpenSubagentHandler;
  readonly statusById?: ReadonlyMap<string, SubagentStatus>;
}

export type SubagentOpenContextValue = OpenSubagentHandler | SubagentContextValue;

export const SubagentOpenContext = createContext<SubagentOpenContextValue>(undefined);

export function useOpenSubagent(): OpenSubagentHandler {
  const value = useContext(SubagentOpenContext);
  return typeof value === "function" ? value : value?.onOpen;
}

export function useSubagentStatus(agentId: string | null | undefined): SubagentStatus | undefined {
  const value = useContext(SubagentOpenContext);
  if (!agentId || typeof value !== "object" || value === null) return undefined;
  return value.statusById?.get(agentId.toLowerCase());
}
