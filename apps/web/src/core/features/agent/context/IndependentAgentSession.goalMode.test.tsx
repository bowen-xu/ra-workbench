// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentContextGateway } from "../../../services/agentContextGateway";
import { selectAppStorage } from "../../../runtime/appStorage";
import { DemoAgentHistory } from "../../../../app/previews/agent/DemoAgentHistory";
import { resetAgentConversationProjectionCacheForTests } from "../useAgentConversation";
import {
  agentConversationBootstrapGateway,
  agentGoalGateway,
  agentPluginToolApprovalGateway,
  agentSubtaskGateway,
  agentWebAccessGateway,
  type AgentConversationGoalRecord,
} from "../../../public/agent";
import { OPEN_TEXT_DOCUMENT, type TextDocumentRequest } from "../../../components/text-editor/textDocumentEvents";
import { notify } from "../../../services/notifications";
import type { AgentCanvasMessage } from "../AgentCanvasMessage";
import { IndependentAgentSession } from "./IndependentAgentSession";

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
  useAgentContextCandidates: () => [],
  useAgentContextSuggestions: () => [],
}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeGoalRecord(
  conversationId: string,
  overrides: Partial<AgentConversationGoalRecord> = {},
): AgentConversationGoalRecord {
  return {
    conversationId,
    objective: "梳理扩散模型知识体系",
    status: "active",
    summary: null,
    tokenBudget: 50_000,
    tokensUsed: 12_500,
    timeUsedSeconds: 120,
    continuationCount: 2,
    maxContinuations: 16,
    createdAtMs: 1_700_000_000_000,
    updatedAtMs: 1_700_000_120_000,
    ...overrides,
  };
}

describe("IndependentAgentSession Goal Mode lifecycle", () => {
  const conversationId = "11111111-1111-4111-8111-111111111199";
  let close: (() => Promise<void>) | undefined;

  afterEach(async () => {
    await close?.();
    close = undefined;
    vi.restoreAllMocks();
    resetAgentConversationProjectionCacheForTests();
    localStorage.clear();
  });

  function createGateway(): {
    gateway: AgentContextGateway;
    history: DemoAgentHistory;
    prepare: ReturnType<typeof vi.fn>;
    start: ReturnType<typeof vi.fn>;
  } {
    const history = new DemoAgentHistory();
    let seq = 0;
    const prepare = vi.fn(async (request: { conversationId: string; requestId: string; text: string }) => {
      seq += 1;
      return {
        conversationId: request.conversationId,
        requestId: request.requestId,
        turnId: `turn-${seq}`,
        contextSnapshotId: `snap-${seq}`,
        input: { text: request.text, userInput: [] },
      };
    });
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
      prepare: prepare as unknown as AgentContextGateway["prepare"],
      restore: async frozen => frozen,
      start: start as unknown as AgentContextGateway["start"],
      interrupt: async () => undefined,
    };
    return { gateway, history, prepare, start };
  }

  it("keeps Goal Mode enabled when an external draft messageRequest races with async goal get(id) returning null", async () => {
    selectAppStorage(localStorage);
    let resolveGoalRead!: (value: AgentConversationGoalRecord | null) => void;
    vi.spyOn(agentGoalGateway, "get").mockImplementation(
      () => new Promise<AgentConversationGoalRecord | null>(resolve => {
        resolveGoalRead = resolve;
      }),
    );
    vi.spyOn(agentGoalGateway, "getPolicy").mockResolvedValue({ allowed: true, source: "default" });

    const { gateway, history } = createGateway();
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    close = async () => {
      await act(async () => root.unmount());
      container.remove();
      history.dispose();
    };

    const resolved = vi.fn();
    const rejected = vi.fn();
    const messageRequest: AgentCanvasMessage = {
      text: "请根据所选材料生成学习体系",
      options: { mode: "draft", goalMode: true },
      resolve: resolved,
      reject: rejected,
    };

    await act(async () => {
      root.render(
        <IndependentAgentSession
          id={conversationId}
          title="学习项目对话"
          gateway={gateway}
          open
          onOpenChange={() => undefined}
          headerControls={null}
          onStarted={() => undefined}
          messageRequest={messageRequest}
        />,
      );
    });

    expect(resolved).toHaveBeenCalledOnce();
    expect(rejected).not.toHaveBeenCalled();
    expect(container.querySelector<HTMLTextAreaElement>("textarea")?.value).toBe("请根据所选材料生成学习体系");
    expect(container.querySelector('button[aria-label="清除目标"]')).not.toBeNull();

    // Even after the initial agentGoalGateway.get(id) resolves with null, the armed draft Goal Mode must stay active!
    await act(async () => {
      resolveGoalRead(null);
      await Promise.resolve();
    });

    expect(container.querySelector('button[aria-label="清除目标"]')).not.toBeNull();
  });

  it("wires AgentTaskStack goal row without queue state, supports /goal subcommands, edit, and context policy toggle", async () => {
    selectAppStorage(localStorage);
    const initialGoal = makeGoalRecord(conversationId);
    vi.spyOn(agentGoalGateway, "get").mockResolvedValue(initialGoal);
    vi.spyOn(agentGoalGateway, "getPolicy").mockResolvedValue({ allowed: true, source: "default" });
    const setGoalSpy = vi.spyOn(agentGoalGateway, "set").mockImplementation(async (req) => {
      if (req.action === "pause") return makeGoalRecord(conversationId, { status: "paused" });
      if (req.action === "resume") return makeGoalRecord(conversationId, { status: "active" });
      if (req.action === "clear") return null;
      if (req.action === "update_objective") return makeGoalRecord(conversationId, { objective: req.objective ?? "" });
      if (req.action === "set_budget") return makeGoalRecord(conversationId, { tokenBudget: req.tokenBudget ?? null });
      return initialGoal;
    });
    const setPolicySpy = vi.spyOn(agentGoalGateway, "setPolicy").mockImplementation(async (_id, allowed) => ({
      allowed,
      source: "conversation",
    }));

    const { gateway, history, prepare, start } = createGateway();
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
          title="研究对话"
          gateway={gateway}
          open
          onOpenChange={() => undefined}
          headerControls={null}
          onStarted={() => undefined}
        />,
      );
    });

    // AgentTaskStack renders the goal row even though gateway.queue is undefined (no queue.state).
    // When the session is idle (!running), an active record renders in paused/resumable state rather than fake-running.
    await vi.waitFor(() => {
      expect(container.querySelector(".agent-task-stack.has-goal")).not.toBeNull();
    });
    expect(container.querySelector(".agent-goal strong")?.textContent).toBe("暂停目标");
    expect(container.querySelector(".agent-goal-status-dot.running")).toBeNull();
    expect(container.querySelector(".agent-goal-usage")).toBeNull();

    // Pause via /goal pause
    const input = container.querySelector<HTMLTextAreaElement>("textarea")!;
    const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    await act(async () => {
      setValue.call(input, "/goal pause");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    await vi.waitFor(() => {
      expect(setGoalSpy).toHaveBeenCalledWith({ conversationId, action: "pause" });
      expect(container.querySelector(".agent-goal strong")?.textContent).toBe("暂停目标");
    });

    // Resume via /goal resume while idle triggers continuation turn without overwriting the goal
    await act(async () => {
      setValue.call(input, "/goal resume");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    await vi.waitFor(() => {
      expect(setGoalSpy).toHaveBeenCalledWith({ conversationId, action: "resume" });
      expect(prepare).toHaveBeenCalledTimes(1);
      expect(start).toHaveBeenCalledTimes(1);
    });
    expect(setGoalSpy.mock.calls.some(call => call[0].action === "activate")).toBe(false);

    // Clicking "编辑目标" opens the general TextEditor tab (manual save only, no modal)
    const openedDocs: TextDocumentRequest[] = [];
    const onOpenTextDocument = (event: Event) => {
      event.preventDefault();
      openedDocs.push((event as CustomEvent<TextDocumentRequest>).detail);
    };
    window.addEventListener(OPEN_TEXT_DOCUMENT, onOpenTextDocument);
    try {
      await act(async () => {
        container.querySelector<HTMLButtonElement>('[aria-label="编辑目标"]')?.click();
      });
      expect(document.querySelector(".agent-goal-modal")).toBeNull();
      expect(openedDocs).toHaveLength(1);
      const doc = openedDocs[0]!;
      expect(doc.id).toBe(`goal:${conversationId}`);
      expect(doc.path).toBe("目标 · 研究对话.md");
      expect(doc.title).toBe("目标 · 研究对话");
      expect(doc.content).toBe("梳理扩散模型知识体系");
      expect(doc.baseline).toBe("梳理扩散模型知识体系");
      expect(setGoalSpy.mock.calls.some(call => call[0].action === "update_objective")).toBe(false);

      await expect(doc.save!("   ", doc.baseline!)).rejects.toThrow("目标内容不能为空");
      await act(async () => {
        await doc.save!("  更新目标内容  ", doc.baseline!);
      });
      await vi.waitFor(() => {
        expect(setGoalSpy).toHaveBeenCalledWith({
          conversationId,
          action: "update_objective",
          objective: "更新目标内容",
        });
        expect(container.querySelector(".agent-goal-label")?.textContent).toBe("更新目标内容");
      });
      expect(setGoalSpy.mock.calls.some(call => call[0].action === "set_budget")).toBe(false);
    } finally {
      window.removeEventListener(OPEN_TEXT_DOCUMENT, onOpenTextDocument);
    }

    // Without a mounted text-document host, show a clear error toast
    vi.mocked(notify.error).mockClear();
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[aria-label="编辑目标"]')?.click();
    });
    expect(notify.error).toHaveBeenCalledWith("无法打开目标编辑器标签页。");

    // Toggle off Goal Mode in context dialog
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[aria-label="上下文管理"]')?.click();
    });
    const policySwitch = document.querySelector<HTMLButtonElement>('button[role="switch"][aria-label="允许目标模式"]');
    expect(policySwitch).not.toBeNull();
    await act(async () => {
      policySwitch!.click();
    });
    await vi.waitFor(() => {
      expect(setPolicySpy).toHaveBeenCalledWith(conversationId, false);
    });
    expect(container.querySelector(".agent-goal")).toBeNull();
    expect(container.querySelector('button[aria-label="清除目标"]')).toBeNull();
  });

  it("preserves an active goal on ordinary follow-up messages and replaces it only on explicit /goal <objective>", async () => {
    selectAppStorage(localStorage);
    const activeGoal = makeGoalRecord(conversationId);
    vi.spyOn(agentGoalGateway, "get").mockResolvedValue(activeGoal);
    vi.spyOn(agentGoalGateway, "getPolicy").mockResolvedValue({ allowed: true, source: "default" });
    const setGoalSpy = vi.spyOn(agentGoalGateway, "set").mockImplementation(async (req) => {
      if (req.action === "activate") {
        return makeGoalRecord(conversationId, { objective: req.objective ?? "", tokensUsed: 0, continuationCount: 0 });
      }
      return activeGoal;
    });

    const { gateway, history, prepare } = createGateway();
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
          title="研究对话"
          gateway={gateway}
          open
          onOpenChange={() => undefined}
          headerControls={null}
          onStarted={() => undefined}
        />,
      );
    });

    await vi.waitFor(() => {
      expect(container.querySelector(".agent-goal-label")?.textContent).toBe("梳理扩散模型知识体系");
    });

    const input = container.querySelector<HTMLTextAreaElement>("textarea")!;
    const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;

    // Ordinary follow-up message while goal is active must NOT call activate (which would overwrite objective & counters)
    await act(async () => {
      setValue.call(input, "请把第三节的公式补充更详细一些");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    await vi.waitFor(() => {
      expect(prepare).toHaveBeenCalledTimes(1);
    });
    expect(setGoalSpy).not.toHaveBeenCalled();

    // Explicit /goal <new objective> replaces the active goal
    await act(async () => {
      setValue.call(input, "/goal 转向梳理实验消融分析");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    await vi.waitFor(() => {
      expect(setGoalSpy).toHaveBeenCalledWith({
        conversationId,
        action: "activate",
        objective: "转向梳理实验消融分析",
      });
    });
  });

  it("allows resuming a legacy budget_limited goal without forced token budget refusal", async () => {
    selectAppStorage(localStorage);
    const limitedGoal = makeGoalRecord(conversationId, {
      status: "budget_limited",
      tokenBudget: 50_000,
      tokensUsed: 50_000,
    });
    const resumedGoal = makeGoalRecord(conversationId, {
      status: "active",
      tokenBudget: null,
      tokensUsed: 50_000,
    });
    vi.spyOn(agentGoalGateway, "get").mockResolvedValue(limitedGoal);
    vi.spyOn(agentGoalGateway, "getPolicy").mockResolvedValue({ allowed: true, source: "default" });
    const setGoalSpy = vi.spyOn(agentGoalGateway, "set").mockResolvedValue(resumedGoal);
    vi.mocked(notify.info).mockClear();

    const { gateway, history, prepare, start } = createGateway();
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
          title="遗留预算状态对话"
          gateway={gateway}
          open
          onOpenChange={() => undefined}
          headerControls={null}
          onStarted={() => undefined}
        />,
      );
    });

    await vi.waitFor(() => {
      expect(container.querySelector(".agent-goal strong")?.textContent).toBe("暂停目标");
    });

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[aria-label="继续目标"]')?.click();
    });

    await vi.waitFor(() => {
      expect(setGoalSpy).toHaveBeenCalledWith({ conversationId, action: "resume" });
      expect(prepare).toHaveBeenCalledTimes(1);
      expect(start).toHaveBeenCalledTimes(1);
    });
    expect(notify.info).not.toHaveBeenCalledWith(expect.stringContaining("Token 预算"));
  });

  it("hides the composer goal bar once complete and surfaces completed history in 概览面板", async () => {
    selectAppStorage(localStorage);
    const completedGoal = makeGoalRecord(conversationId, {
      status: "complete",
      summary: "已输出全部综述章节",
    });
    vi.spyOn(agentGoalGateway, "get").mockResolvedValue(completedGoal);
    vi.spyOn(agentGoalGateway, "getPolicy").mockResolvedValue({ allowed: true, source: "default" });
    vi.spyOn(agentGoalGateway, "listHistory").mockResolvedValue([
      {
        id: "history-1",
        conversationId,
        objective: completedGoal.objective,
        summary: completedGoal.summary,
        tokensUsed: completedGoal.tokensUsed,
        timeUsedSeconds: completedGoal.timeUsedSeconds,
        continuationCount: completedGoal.continuationCount,
        createdAtMs: completedGoal.createdAtMs,
        completedAtMs: completedGoal.updatedAtMs,
      },
    ]);

    const { gateway, history } = createGateway();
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
          title="已完成目标对话"
          gateway={gateway}
          open
          onOpenChange={() => undefined}
          headerControls={null}
          onStarted={() => undefined}
        />,
      );
    });

    await vi.waitFor(() => {
      expect(container.querySelector('button[aria-label="概览面板"]')).not.toBeNull();
    });
    // Completed goal must NOT show the AgentTaskStack bar above the composer.
    expect(container.querySelector(".agent-goal")).toBeNull();
  });

  it("treats an active goal as paused when idle (!running) and resumes in a single click", async () => {
    selectAppStorage(localStorage);
    const strandedActiveGoal = makeGoalRecord(conversationId, { status: "active" });
    vi.spyOn(agentGoalGateway, "get").mockResolvedValue(strandedActiveGoal);
    vi.spyOn(agentGoalGateway, "getPolicy").mockResolvedValue({ allowed: true, source: "default" });
    vi.spyOn(agentGoalGateway, "listHistory").mockResolvedValue([]);
    const setGoalSpy = vi.spyOn(agentGoalGateway, "set").mockResolvedValue(strandedActiveGoal);

    const { gateway, history, prepare, start } = createGateway();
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
          title="中断恢复对话"
          gateway={gateway}
          open
          onOpenChange={() => undefined}
          headerControls={null}
          onStarted={() => undefined}
        />,
      );
    });

    await vi.waitFor(() => {
      expect(container.querySelector(".agent-goal")).not.toBeNull();
    });
    expect(container.querySelector(".agent-goal-status-dot.running")).toBeNull();
    expect(container.querySelector('[aria-label="暂停目标"]')).toBeNull();
    const resumeButton = container.querySelector<HTMLButtonElement>('[aria-label="继续目标"]');
    expect(resumeButton).not.toBeNull();

    await act(async () => {
      resumeButton!.click();
    });

    await vi.waitFor(() => {
      expect(setGoalSpy).toHaveBeenCalledWith({ conversationId, action: "resume" });
      expect(prepare).toHaveBeenCalledTimes(1);
      expect(start).toHaveBeenCalledTimes(1);
    });
    expect(setGoalSpy).not.toHaveBeenCalledWith({ conversationId, action: "pause" });
  });

  it("populates mount-time state from a single bootstrap read without firing redundant individual IPCs", async () => {
    selectAppStorage(localStorage);
    const goal = makeGoalRecord(conversationId, { status: "paused", objective: "聚合启动测试目标" });
    const historyItem = {
      id: "boot-history-1",
      conversationId,
      objective: "已完成历史目标",
      summary: "完成摘要",
      tokensUsed: 4200,
      timeUsedSeconds: 65,
      continuationCount: 1,
      createdAtMs: 1_700_000_000_000,
      completedAtMs: 1_700_000_065_000,
    };
    const bootstrapSpy = vi.spyOn(agentConversationBootstrapGateway, "read").mockResolvedValue({
      schemaVersion: 1,
      conversationId,
      goalPolicy: { allowed: true, source: "default" },
      goal,
      goalHistory: [historyItem],
      webAccessPolicy: { globalEnabled: true, conversationOverride: "deny", effectiveEnabled: false },
      subtasks: [],
      pendingPluginToolApprovals: [],
      pendingSystemDocumentApprovals: [],
    });
    const goalPolicySpy = vi.spyOn(agentGoalGateway, "getPolicy");
    const goalGetSpy = vi.spyOn(agentGoalGateway, "get");
    const goalHistorySpy = vi.spyOn(agentGoalGateway, "listHistory");
    const webAccessSpy = vi.spyOn(agentWebAccessGateway, "getPolicy");
    const subtasksSpy = vi.spyOn(agentSubtaskGateway, "list");
    const pluginApprovalSpy = vi.spyOn(agentPluginToolApprovalGateway, "pending");

    const { gateway, history } = createGateway();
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
          title="聚合启动对话"
          gateway={gateway}
          open
          onOpenChange={() => undefined}
          headerControls={null}
          onStarted={() => undefined}
        />,
      );
    });

    await vi.waitFor(() => {
      expect(container.querySelector(".agent-goal-label")?.textContent).toBe("聚合启动测试目标");
      expect(container.querySelector('button[aria-label="概览面板"]')).not.toBeNull();
    });

    expect(bootstrapSpy).toHaveBeenCalledExactlyOnceWith(conversationId);
    expect(goalPolicySpy).not.toHaveBeenCalled();
    expect(goalGetSpy).not.toHaveBeenCalled();
    expect(goalHistorySpy).not.toHaveBeenCalled();
    expect(webAccessSpy).not.toHaveBeenCalled();
    expect(subtasksSpy).not.toHaveBeenCalled();
    expect(pluginApprovalSpy).not.toHaveBeenCalled();
  });
});
