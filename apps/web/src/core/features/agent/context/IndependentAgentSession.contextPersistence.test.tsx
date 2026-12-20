// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EMPTY_AGENT_CONTEXT, type AgentContextSelection, type AgentContextState } from "@research-assistant/core/agent";
import type { AgentContextGateway } from "../../../services/agentContextGateway";
import { selectAppStorage } from "../../../runtime/appStorage";
import { DemoAgentHistory } from "../../../../app/previews/agent/DemoAgentHistory";
import { resetAgentConversationProjectionCacheForTests } from "../useAgentConversation";
import { agentGoalGateway } from "../../../public/agent";
import type { AgentCanvasMessage } from "../AgentCanvasMessage";
import { independentSessionStorage } from "../session/agentNavigationCoordinator";
import { readConversationContext } from "./contextStorage";
import { IndependentAgentSession } from "./IndependentAgentSession";

const mockCandidates = vi.hoisted(() => ({ current: [] as AgentContextSelection[] }));

vi.mock("../../../services/notifications", () => ({
  notify: {
    error: vi.fn(),
    info: vi.fn(),
    success: vi.fn(),
    warning: vi.fn(),
    dismiss: vi.fn(),
  },
}));
vi.mock("./AgentContextProvider", () => ({
  useAgentContextCandidates: () => mockCandidates.current,
  useAgentContextSuggestions: () => mockCandidates.current,
}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("IndependentAgentSession external resource context persistence", () => {
  const conversationId = "22222222-2222-4222-8222-222222222201";
  let close: (() => Promise<void>) | undefined;

  afterEach(async () => {
    await close?.();
    close = undefined;
    mockCandidates.current = [];
    vi.restoreAllMocks();
    resetAgentConversationProjectionCacheForTests();
    localStorage.clear();
  });

  it("waits for nativeContext hydration on a newly created persisted conversation and persists draft resources to Core without being clobbered", async () => {
    selectAppStorage(localStorage);
    vi.spyOn(agentGoalGateway, "get").mockResolvedValue(null);
    vi.spyOn(agentGoalGateway, "getPolicy").mockResolvedValue({ allowed: true, source: "default" });

    const history = new DemoAgentHistory();
    let resolveRead!: (value: { readonly revision: number; readonly state: AgentContextState } | null) => void;
    let storedNative: { revision: number; state: AgentContextState } = { revision: 0, state: EMPTY_AGENT_CONTEXT };

    const readConfiguration = vi.fn(
      () =>
        new Promise<{ readonly revision: number; readonly state: AgentContextState } | null>(resolve => {
          resolveRead = resolve;
        }),
    );
    const saveConfiguration = vi.fn(async (_id: string, expectedRevision: number, state: AgentContextState) => {
      storedNative = { revision: expectedRevision + 1, state };
      return storedNative;
    });
    const prepare = vi.fn(async (request: { conversationId: string; requestId: string; text: string; resources: unknown[] }) => ({
      conversationId: request.conversationId,
      requestId: request.requestId,
      turnId: "turn-1",
      contextSnapshotId: "snap-1",
      input: { text: request.text, userInput: [] },
    }));
    const start = vi.fn(async (frozen: { conversationId: string; turnId: string }) => ({
      conversationId: frozen.conversationId,
      turnId: frozen.turnId,
      outcome: "completed",
    }));

    const gateway: AgentContextGateway = {
      sessions: history.gateway,
      list: async () => [],
      search: async () => [],
      catalog: async () => [],
      readConfiguration,
      saveConfiguration,
      prepare: prepare as unknown as AgentContextGateway["prepare"],
      restore: async frozen => frozen,
      start: start as unknown as AgentContextGateway["start"],
      interrupt: async () => undefined,
    };

    const sourceResource = {
      kind: "source",
      resourceId: "8feac119-46fb-4a60-a56c-6427847fb730",
      attachmentId: "e65f61b8-1eaf-4df7-a4d4-f488234df832",
    } as const;
    mockCandidates.current = [{ resource: sourceResource, label: "Three reasons why AI is not conscious" }];

    const resolved = vi.fn();
    const rejected = vi.fn();
    const messageRequest: AgentCanvasMessage = {
      text: "请整理该材料的知识体系",
      resources: [sourceResource],
      options: { mode: "draft", goalMode: true, conversationId },
      resolve: resolved,
      reject: rejected,
    };

    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    close = async () => {
      await act(async () => root.unmount());
      container.remove();
      history.dispose();
    };

    await act(async () => {
      root.render(
        <IndependentAgentSession
          id={conversationId}
          title="新对话"
          gateway={gateway}
          open
          pending={false}
          messageRequest={messageRequest}
          onOpenChange={() => undefined}
          headerControls={null}
          onStarted={() => undefined}
        />,
      );
    });

    // While Core's initial readConfiguration is still in flight, draft must NOT resolve or save prematurely.
    expect(resolved).not.toHaveBeenCalled();
    expect(saveConfiguration).not.toHaveBeenCalled();

    // Now Core returns an empty native context for the brand-new persisted conversation.
    await act(async () => {
      resolveRead({ revision: 1, state: EMPTY_AGENT_CONTEXT });
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    // After hydration completes, the draft resources MUST be merged and durably saved to Core native context!
    expect(rejected).not.toHaveBeenCalled();
    expect(resolved).toHaveBeenCalledTimes(1);
    expect(saveConfiguration).toHaveBeenCalledTimes(1);
    expect(storedNative.state.persistent).toEqual([
      {
        resource: sourceResource,
        label: "Three reasons why AI is not conscious",
      },
    ]);
    expect(readConversationContext(conversationId).persistent).toEqual(storedNative.state.persistent);
  });

  it("waits for nativeContext.ready before dispatching a non-draft external messageRequest with resources", async () => {
    selectAppStorage(localStorage);
    vi.spyOn(agentGoalGateway, "get").mockResolvedValue(null);
    vi.spyOn(agentGoalGateway, "getPolicy").mockResolvedValue({ allowed: true, source: "default" });

    const history = new DemoAgentHistory();
    let resolveRead!: (value: { readonly revision: number; readonly state: AgentContextState } | null) => void;
    const readConfiguration = vi.fn(
      () =>
        new Promise<{ readonly revision: number; readonly state: AgentContextState } | null>(resolve => {
          resolveRead = resolve;
        }),
    );
    const saveConfiguration = vi.fn(async (_id: string, expectedRevision: number, state: AgentContextState) => ({
      revision: expectedRevision + 1,
      state,
    }));
    const prepare = vi.fn(async (request: { conversationId: string; requestId: string; text: string; resources: unknown[] }) => ({
      conversationId: request.conversationId,
      requestId: request.requestId,
      turnId: "turn-1",
      contextSnapshotId: "snap-1",
      input: { text: request.text, userInput: [] },
    }));
    const start = vi.fn(async (frozen: { conversationId: string; turnId: string }) => ({
      conversationId: frozen.conversationId,
      turnId: frozen.turnId,
      outcome: "completed",
    }));

    const gateway: AgentContextGateway = {
      sessions: history.gateway,
      list: async () => [],
      search: async () => [],
      catalog: async () => [],
      readConfiguration,
      saveConfiguration,
      prepare: prepare as unknown as AgentContextGateway["prepare"],
      restore: async frozen => frozen,
      start: start as unknown as AgentContextGateway["start"],
      interrupt: async () => undefined,
    };

    const sourceResource = {
      kind: "source",
      resourceId: "8feac119-46fb-4a60-a56c-6427847fb730",
      attachmentId: "e65f61b8-1eaf-4df7-a4d4-f488234df832",
    } as const;

    const resolved = vi.fn();
    const rejected = vi.fn();
    const messageRequest: AgentCanvasMessage = {
      text: "请解释这一段",
      resources: [sourceResource],
      options: { conversationId },
      resolve: resolved,
      reject: rejected,
    };

    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    close = async () => {
      await act(async () => root.unmount());
      container.remove();
      history.dispose();
    };

    await act(async () => {
      root.render(
        <IndependentAgentSession
          id={conversationId}
          title="已有对话"
          gateway={gateway}
          open
          pending={false}
          messageRequest={messageRequest}
          onOpenChange={() => undefined}
          headerControls={null}
          onStarted={() => undefined}
        />,
      );
    });

    // Must NOT drop or dispatch while nativeContext is still loading.
    expect(prepare).not.toHaveBeenCalled();

    await act(async () => {
      resolveRead({ revision: 1, state: EMPTY_AGENT_CONTEXT });
      await new Promise(resolve => setTimeout(resolve, 20));
    });

    expect(rejected).not.toHaveBeenCalled();
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(prepare.mock.calls[0]?.[0]?.resources).toContainEqual(sourceResource);
    expect(saveConfiguration).toHaveBeenCalledTimes(1);
  });

  it("waits for taskObservation checking to settle on a reused conversation instead of immediately rejecting draft mode", async () => {
    selectAppStorage(localStorage);
    vi.spyOn(agentGoalGateway, "get").mockResolvedValue(null);
    vi.spyOn(agentGoalGateway, "getPolicy").mockResolvedValue({ allowed: true, source: "default" });

    const turnId = "33333333-3333-4333-8333-333333333301";
    const runId = "44444444-4444-4444-8444-444444444401";
    localStorage.setItem(
      `research-assistant:agent-task-observation:v1:${conversationId}`,
      JSON.stringify({ conversationId, turnId, runId }),
    );

    const history = new DemoAgentHistory();
    let resolveObserve!: (value: unknown) => void;
    const observe = vi.fn(
      () =>
        new Promise(resolve => {
          resolveObserve = resolve;
        }),
    );
    const saveConfiguration = vi.fn(async (_id: string, expectedRevision: number, state: AgentContextState) => ({
      revision: expectedRevision + 1,
      state,
    }));

    const gateway: AgentContextGateway = {
      sessions: history.gateway,
      list: async () => [],
      search: async () => [],
      catalog: async () => [],
      readConfiguration: async () => ({ revision: 1, state: EMPTY_AGENT_CONTEXT }),
      saveConfiguration,
      taskObservation: { observe: observe as unknown as NonNullable<AgentContextGateway["taskObservation"]>["observe"] },
      prepare: async () => { throw new Error("unused"); },
      restore: async frozen => frozen,
      start: async () => { throw new Error("unused"); },
      interrupt: async () => undefined,
    };

    const sourceResource = {
      kind: "source",
      resourceId: "8feac119-46fb-4a60-a56c-6427847fb730",
      attachmentId: "e65f61b8-1eaf-4df7-a4d4-f488234df832",
    } as const;
    mockCandidates.current = [{ resource: sourceResource, label: "示例材料" }];

    const resolved = vi.fn();
    const rejected = vi.fn();
    const messageRequest: AgentCanvasMessage = {
      text: "请更新本项目的知识体系",
      resources: [sourceResource],
      options: { mode: "draft", goalMode: true, conversationId },
      resolve: resolved,
      reject: rejected,
    };

    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    close = async () => {
      await act(async () => root.unmount());
      container.remove();
      history.dispose();
    };

    await act(async () => {
      root.render(
        <IndependentAgentSession
          id={conversationId}
          title="已有对话"
          gateway={gateway}
          open
          pending={false}
          messageRequest={messageRequest}
          onOpenChange={() => undefined}
          headerControls={null}
          onStarted={() => undefined}
        />,
      );
      await Promise.resolve();
    });

    // While taskObservation is still in startup "checking", draft must WAIT rather than reject!
    expect(rejected).not.toHaveBeenCalled();
    expect(resolved).not.toHaveBeenCalled();

    // Once observation confirms the prior run is active/tracking (or settled), draft proceeds.
    await act(async () => {
      resolveObserve({
        schemaVersion: 1,
        conversationId,
        turnId,
        runId,
        status: { type: "pending" },
      });
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(rejected).not.toHaveBeenCalled();
    expect(resolved).toHaveBeenCalledTimes(1);
    expect(saveConfiguration).toHaveBeenCalledTimes(1);
  });

  it("auto-includes all active workspace candidates when creating a pending blank conversation", () => {
    selectAppStorage(localStorage);
    const c1: AgentContextSelection = {
      resource: { kind: "source", resourceId: "source-a", attachmentId: "file-a" },
      label: "材料 A",
    };
    const c2: AgentContextSelection = {
      resource: { kind: "source", resourceId: "source-b", attachmentId: "file-b" },
      label: "材料 B",
    };
    const draftId = independentSessionStorage.preparePendingDraft(localStorage, [c1, c2], () => "draft-multi");
    expect(draftId).toBe("draft-multi");
    expect(readConversationContext(draftId).persistent).toEqual([c1, c2]);
  });
});
