import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import type { AgentNoteSteeringScope, AgentQueueEditScope, AgentSteeringHandoffIntent, AgentWorkspaceSteerRequest } from "@research-assistant/core/agent";
import { AgentSteeringHandoffRegistry, AgentSteeringRegistry } from "@research-assistant/data/agent";
import { agentNoteSteeringGateway, agentSteeringGateway } from "../../services/agentGateway";
import { agentContextGateway } from "../../services/agentContextGateway";
import { PendingSteeringOrderStore } from "./PendingSteeringOrderStore";
import { captureQueueOwnerIntent } from "./captureQueueOwnerIntent";
import type { AgentSteeringOwners } from "@research-assistant/workbench-sdk/agent-submission";

type WorkspaceScope = Omit<AgentWorkspaceSteerRequest, "inputId" | "text">;
type HandoffSend = {
  conversationId: string;
  turnId: string;
  inputId: string;
  text: string;
  userInput: AgentSteeringHandoffIntent["userInput"];
};

export function sendScopedHandoff(request: HandoffSend, scope: AgentQueueEditScope): Promise<unknown> {
  if (!("resourceId" in scope))
    return agentContextGateway.steer!(request);
  if (scope.kind === "workspace") {
    return agentSteeringGateway.steerWorkspace({ ...request, resourceId: scope.resourceId });
  }
  if (scope.kind === "note" || scope.kind === "readingNote") {
    return agentNoteSteeringGateway.steer({ ...request, scope: { kind: scope.kind, resourceId: scope.resourceId } });
  }
  throw new Error(`UNSUPPORTED_STEERING_SCOPE:${scope.kind}`);
}

function createOwners() {
  return {
    pendingOrder: new PendingSteeringOrderStore(),
    conversations: new AgentSteeringRegistry<{
      conversationId: string;
      turnId: string;
    }>(request => agentContextGateway.steer!(request), () => crypto.randomUUID(), captureQueueOwnerIntent),
    handoffs: new AgentSteeringHandoffRegistry({
      read: (id, epoch) => agentContextGateway.steeringHandoff!.read(id, epoch),
      prepare: intent => agentContextGateway.steeringHandoff!.prepare(intent),
      resolution: (intent, epoch) => agentContextGateway.steeringHandoff!.resolution(intent, epoch),
      finish: (intent, epoch) => agentContextGateway.steeringHandoff!.finish(intent, epoch),
      release: (intent, epoch) => agentContextGateway.steeringHandoff!.release(intent, epoch),
      cancelUnregistered: (intent, epoch) => agentContextGateway.steeringHandoff!.cancelUnregistered(intent, epoch),
    }, sendScopedHandoff, () => crypto.randomUUID(), () => true, agentContextGateway.steeringHandoff, captureQueueOwnerIntent),
    workspace: new AgentSteeringRegistry<WorkspaceScope>(request => agentSteeringGateway.steerWorkspace(request), () => crypto.randomUUID(), captureQueueOwnerIntent),
    notes: new AgentSteeringRegistry<AgentNoteSteeringScope>(request => agentNoteSteeringGateway.steer(request), () => crypto.randomUUID(), captureQueueOwnerIntent),
  };
}
const Context = createContext<ReturnType<typeof createOwners> | null>(null);

export function AgentSteeringProvider({ children }: {
  readonly children: ReactNode;
}): React.JSX.Element {
  const [owners] = useState(createOwners);
  useEffect(() => {
    const workspace = owners.workspace.retain();
    const notes = owners.notes.retain();
    const conversations = owners.conversations.retain();
    const handoffs = owners.handoffs.retain();
    return () => {
      workspace();
      notes();
      conversations();
      handoffs();
    };
  }, [owners]);
  return <Context.Provider value={owners}>{children}</Context.Provider>;
}

export function useAgentSteeringOwners(): AgentSteeringOwners | null {
  return useContext(Context);
}
