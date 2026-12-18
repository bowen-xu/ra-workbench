export {
  CONVERSATION_PENDING_STORAGE_KEY,
  INDEPENDENT_SELECTED_STORAGE_KEY,
  NavigationEpochController,
  PendingCanvasMessageGate,
  contextAutoStorageKey,
  independentSessionStorage,
  type StartupIndependentSelection,
} from "./agentNavigationCoordinator";

export {
  AgentCanvasHost,
  AgentCanvasShell,
  useAgentCanvasExternalSubmission,
  useAgentCanvasHostVisible,
  useAgentCanvasMessage,
} from "../AgentCanvasShell";

export type { AgentCanvasMessage, AgentCanvasMessageOptions } from "../AgentCanvasMessage";

export {
  resetAgentConversationProjectionCacheForTests,
  useAgentConversation,
  type AgentConversationAccess,
  type AgentConversationView,
} from "../useAgentConversation";

export {
  clearAgentSessionSelection,
  readAgentSessionSelection,
  writeAgentSessionSelection,
} from "../agentSessionSelection";

export { openAgentConversation } from "../openAgentConversation";
