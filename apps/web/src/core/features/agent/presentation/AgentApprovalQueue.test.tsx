/** @vitest-environment happy-dom */

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SystemDocumentGateway } from "@research-assistant/core/agent";

const platformEventListeners = new Map<string, Set<(payload: unknown) => void>>();

vi.mock("../../../public/agent", async importOriginal => {
  const actual = await importOriginal<typeof import("../../../public/agent")>();
  return {
    ...actual,
    listenPlatformEvent: vi.fn((name: string, listener: (payload: unknown) => void) => {
      let bucket = platformEventListeners.get(name);
      if (!bucket) {
        bucket = new Set();
        platformEventListeners.set(name, bucket);
      }
      bucket.add(listener);
      return () => {
        bucket?.delete(listener);
      };
    }),
  };
});

function emitPlatformEvent(name: string, payload?: unknown): void {
  for (const listener of platformEventListeners.get(name) ?? []) {
    listener(payload);
  }
}

import type {
  PluginToolApprovalDecision,
  PluginToolApprovalGateway,
  PluginToolApprovalRequest,
} from "../../../public/agent";
import type { BubbledSystemDocumentApproval } from "../../../public/settings";
import { AgentApprovalQueue } from "./AgentApprovalQueue";

const PARENT_ID = "30000000-0000-4000-8000-000000000001";
const SUB_A_ID = "30000000-0000-4000-8000-000000000011";
const SUB_B_ID = "30000000-0000-4000-8000-000000000012";

function makePluginReq(overrides: Partial<PluginToolApprovalRequest> & { id: string }): PluginToolApprovalRequest {
  return {
    conversationId: SUB_A_ID,
    rootConversationId: PARENT_ID,
    sourceSubagentTitle: "核对实验表格",
    createdAtMs: 1_000,
    callId: `call-${overrides.id}`,
    pluginId: "demo-plugin",
    toolName: "demo-plugin__write_item",
    displayToolName: "write_item",
    description: "写入演示数据。",
    argumentsJson: '{"target":"item-1"}',
    riskLevel: "risky",
    ...overrides,
  };
}

function makeDocReq(overrides: Partial<BubbledSystemDocumentApproval> & { id: string }): BubbledSystemDocumentApproval {
  return {
    conversationId: SUB_B_ID,
    rootConversationId: PARENT_ID,
    sourceSubagentTitle: "梳理文献画像",
    createdAtMs: 2_000,
    documentId: "portrait",
    name: "用户研究画像",
    path: "source://agents/prompts/portrait.md",
    before: "旧内容",
    after: "新内容",
    ...overrides,
  };
}

function emptyDocGateway(listRef: { current: readonly BubbledSystemDocumentApproval[] }): SystemDocumentGateway {
  return {
    list: vi.fn(async () => []),
    read: vi.fn(async () => { throw new Error("unused"); }),
    write: vi.fn(async () => { throw new Error("unused"); }),
    pending: vi.fn(async () => listRef.current),
    decide: vi.fn(async (_convId: string, reqId: string) => {
      listRef.current = listRef.current.filter(item => item.id !== reqId);
    }),
  };
}

describe("AgentApprovalQueue", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.useFakeTimers();
    platformEventListeners.clear();
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("renders only one card for concurrent subagent approvals, shows 1 / N counter, and navigates between items", async () => {
    const pluginList = {
      current: [
        makePluginReq({ id: "p-1", createdAtMs: 1_000, sourceSubagentTitle: "子代理 A", argumentsJson: '{"step":1}' }),
        makePluginReq({ id: "p-2", conversationId: SUB_B_ID, createdAtMs: 2_000, sourceSubagentTitle: "子代理 B", argumentsJson: '{"step":2}' }),
      ] as readonly PluginToolApprovalRequest[],
    };
    const docList = { current: [] as readonly BubbledSystemDocumentApproval[] };
    const pluginGateway: PluginToolApprovalGateway = {
      pending: vi.fn(async () => pluginList.current),
      decide: vi.fn(async () => undefined),
    };

    await act(async () => {
      root.render(
        <AgentApprovalQueue
          conversationId={PARENT_ID}
          pluginToolGateway={pluginGateway}
          systemDocumentGateway={emptyDocGateway(docList)}
        />,
      );
    });
    await act(async () => undefined);

    expect(container.querySelectorAll('[data-slot="card"]')).toHaveLength(1);
    expect(container.querySelector("[data-approval-queue-counter]")?.textContent?.trim()).toBe("待处理 1 / 2");
    expect(container.querySelector("[data-subagent-source-badge]")?.textContent).toContain("子代理 A");
    expect(container.textContent).toContain('"step": 1');

    const nextBtn = [...container.querySelectorAll<HTMLButtonElement>("button")].find(btn => btn.textContent?.includes("下一条"))!;
    await act(async () => nextBtn.click());
    expect(container.querySelectorAll('[data-slot="card"]')).toHaveLength(1);
    expect(container.querySelector("[data-approval-queue-counter]")?.textContent?.trim()).toBe("待处理 2 / 2");
    expect(container.querySelector("[data-subagent-source-badge]")?.textContent).toContain("子代理 B");
    expect(container.textContent).toContain('"step": 2');

    const prevBtn = [...container.querySelectorAll<HTMLButtonElement>("button")].find(btn => btn.textContent?.includes("上一条"))!;
    await act(async () => prevBtn.click());
    expect(container.querySelector("[data-approval-queue-counter]")?.textContent?.trim()).toBe("待处理 1 / 2");
    expect(container.querySelector("[data-subagent-source-badge]")?.textContent).toContain("子代理 A");
  });

  it("locks focus on the active card when a new background approval arrives", async () => {
    const pluginList = {
      current: [
        makePluginReq({ id: "p-1", createdAtMs: 1_000, sourceSubagentTitle: "子代理 A" }),
        makePluginReq({ id: "p-2", conversationId: SUB_B_ID, createdAtMs: 2_000, sourceSubagentTitle: "子代理 B" }),
      ] as readonly PluginToolApprovalRequest[],
    };
    const docList = { current: [] as readonly BubbledSystemDocumentApproval[] };
    const pluginGateway: PluginToolApprovalGateway = {
      pending: vi.fn(async () => pluginList.current),
      decide: vi.fn(async () => undefined),
    };

    await act(async () => {
      root.render(
        <AgentApprovalQueue
          conversationId={PARENT_ID}
          pluginToolGateway={pluginGateway}
          systemDocumentGateway={emptyDocGateway(docList)}
        />,
      );
    });
    await act(async () => undefined);

    const nextBtn = [...container.querySelectorAll<HTMLButtonElement>("button")].find(btn => btn.textContent?.includes("下一条"))!;
    await act(async () => nextBtn.click());
    expect(container.querySelector("[data-subagent-source-badge]")?.textContent).toContain("子代理 B");

    // A new approval arrives via platform event; focus must remain on 子代理 B!
    pluginList.current = [
      ...pluginList.current,
      makePluginReq({ id: "p-3", conversationId: "30000000-0000-4000-8000-000000000013", createdAtMs: 3_000, sourceSubagentTitle: "子代理 C" }),
    ];
    await act(async () => {
      emitPlatformEvent("research-assistant:agent-plugin-tool-approval-changed", {
        conversationId: "30000000-0000-4000-8000-000000000013",
        rootConversationId: PARENT_ID,
      });
    });
    await act(async () => undefined);

    expect(container.querySelectorAll('[data-slot="card"]')).toHaveLength(1);
    expect(container.querySelector("[data-approval-queue-counter]")?.textContent?.trim()).toBe("待处理 2 / 3");
    expect(container.querySelector("[data-subagent-source-badge]")?.textContent).toContain("子代理 B");
  });

  it("merges plugin tool and system document approvals into one non-overlapping queue", async () => {
    const pluginList = {
      current: [makePluginReq({ id: "p-1", createdAtMs: 1_000, sourceSubagentTitle: "插件子代理" })] as readonly PluginToolApprovalRequest[],
    };
    const docList = {
      current: [makeDocReq({ id: "d-1", createdAtMs: 2_000, sourceSubagentTitle: "画像子代理" })] as readonly BubbledSystemDocumentApproval[],
    };
    const pluginGateway: PluginToolApprovalGateway = {
      pending: vi.fn(async () => pluginList.current),
      decide: vi.fn(async (_convId: string, reqId: string) => {
        pluginList.current = pluginList.current.filter(item => item.id !== reqId);
      }),
    };
    const docGateway = emptyDocGateway(docList);

    await act(async () => {
      root.render(
        <AgentApprovalQueue
          conversationId={PARENT_ID}
          pluginToolGateway={pluginGateway}
          systemDocumentGateway={docGateway}
        />,
      );
    });
    await act(async () => undefined);

    expect(container.querySelectorAll('[data-slot="card"]')).toHaveLength(1);
    expect(container.querySelector("[data-approval-queue-counter]")?.textContent?.trim()).toBe("待处理 1 / 2");
    expect(container.textContent).toContain("需要确认插件写入操作");
    expect(container.textContent).not.toContain("允许修改内置文档？");

    const allowOnceBtn = [...container.querySelectorAll<HTMLButtonElement>("button")].find(btn => btn.textContent?.trim() === "允许本次")!;
    await act(async () => allowOnceBtn.click());
    await act(async () => undefined);

    // Automatically advances to the system document approval card.
    expect(container.querySelectorAll('[data-slot="card"]')).toHaveLength(1);
    expect(container.querySelector("[data-approval-queue-counter]")).toBeNull();
    expect(container.textContent).toContain("允许修改内置文档？");
    expect(container.querySelector("[data-subagent-source-badge]")?.textContent).toContain("画像子代理");
    expect(container.textContent).toContain("用户研究画像");

    const allowWriteBtn = [...container.querySelectorAll<HTMLButtonElement>("button")].find(btn => btn.textContent?.trim() === "允许本次写入")!;
    await act(async () => allowWriteBtn.click());
    await act(async () => undefined);

    expect(docGateway.decide).toHaveBeenCalledWith(PARENT_ID, "d-1", true);
    expect(container.querySelector('[aria-label="操作审批队列"]')).toBeNull();
  });

  it("sends allow_session when subagent scope checkbox stays checked and allow_subagent_session when unchecked", async () => {
    const pluginList = {
      current: [
        makePluginReq({ id: "p-1", createdAtMs: 1_000, sourceSubagentTitle: "子代理 1" }),
        makePluginReq({ id: "p-2", conversationId: SUB_B_ID, createdAtMs: 2_000, sourceSubagentTitle: "子代理 2" }),
      ] as readonly PluginToolApprovalRequest[],
    };
    const docList = { current: [] as readonly BubbledSystemDocumentApproval[] };
    const decisions: Array<{ reqId: string; decision: PluginToolApprovalDecision }> = [];
    const pluginGateway: PluginToolApprovalGateway = {
      pending: vi.fn(async () => pluginList.current),
      decide: vi.fn(async (_convId: string, reqId: string, decision: PluginToolApprovalDecision) => {
        decisions.push({ reqId, decision });
        if (decision === "allow_session") {
          pluginList.current = [];
        } else {
          pluginList.current = pluginList.current.filter(item => item.id !== reqId);
        }
      }),
    };

    await act(async () => {
      root.render(
        <AgentApprovalQueue
          conversationId={PARENT_ID}
          pluginToolGateway={pluginGateway}
          systemDocumentGateway={emptyDocGateway(docList)}
        />,
      );
    });
    await act(async () => undefined);

    const checkbox = container.querySelector<HTMLButtonElement>('[role="checkbox"]')!;
    expect(checkbox).not.toBeNull();
    expect(checkbox.getAttribute("aria-checked")).toBe("true");
    expect(container.textContent).toContain("本会话允许时，同时对主对话和其他子智能体生效");
    expect(container.textContent).toContain("将一并放行队列中另外 1 个子智能体的同类请求");

    // Uncheck -> clicking 本会话允许 sends allow_subagent_session and keeps the second subagent waiting.
    await act(async () => checkbox.click());
    expect(checkbox.getAttribute("aria-checked")).toBe("false");
    expect(container.textContent).not.toContain("将一并放行队列中另外 1 个子智能体的同类请求");

    const allowSessionBtn = () =>
      [...container.querySelectorAll<HTMLButtonElement>("button")].find(btn => btn.textContent?.trim() === "本会话允许")!;
    await act(async () => allowSessionBtn().click());
    await act(async () => undefined);

    expect(decisions).toEqual([{ reqId: "p-1", decision: "allow_subagent_session" }]);
    expect(container.querySelector("[data-subagent-source-badge]")?.textContent).toContain("子代理 2");

    // On the next card, checkbox resets to checked -> clicking 本会话允许 sends allow_session.
    const nextCheckbox = container.querySelector<HTMLButtonElement>('[role="checkbox"]')!;
    expect(nextCheckbox.getAttribute("aria-checked")).toBe("true");
    await act(async () => allowSessionBtn().click());
    await act(async () => undefined);

    expect(decisions).toEqual([
      { reqId: "p-1", decision: "allow_subagent_session" },
      { reqId: "p-2", decision: "allow_session" },
    ]);
    expect(container.querySelector('[aria-label="操作审批队列"]')).toBeNull();
  });

  it("never polls on a timer in active or idle mode, filters unrelated events, and refreshes on matching events or window focus", async () => {
    const pluginList = { current: [] as readonly PluginToolApprovalRequest[] };
    const docList = { current: [] as readonly BubbledSystemDocumentApproval[] };
    const pluginGateway: PluginToolApprovalGateway = {
      pending: vi.fn(async () => pluginList.current),
      decide: vi.fn(async () => undefined),
    };
    const docGateway = emptyDocGateway(docList);

    await act(async () => {
      root.render(
        <AgentApprovalQueue
          conversationId={PARENT_ID}
          active
          pluginToolGateway={pluginGateway}
          systemDocumentGateway={docGateway}
        />,
      );
    });
    await act(async () => undefined);

    expect(pluginGateway.pending).toHaveBeenCalledTimes(1);
    expect(docGateway.pending).toHaveBeenCalledTimes(1);

    // Advancing timers by 15s must not trigger any polling calls.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    expect(pluginGateway.pending).toHaveBeenCalledTimes(1);
    expect(docGateway.pending).toHaveBeenCalledTimes(1);

    // Switching active -> false must also not poll on a timer.
    await act(async () => {
      root.render(
        <AgentApprovalQueue
          conversationId={PARENT_ID}
          active={false}
          pluginToolGateway={pluginGateway}
          systemDocumentGateway={docGateway}
        />,
      );
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    expect(pluginGateway.pending).toHaveBeenCalledTimes(1);
    expect(docGateway.pending).toHaveBeenCalledTimes(1);

    // Event for an unrelated conversation is ignored.
    await act(async () => {
      emitPlatformEvent("research-assistant:agent-plugin-tool-approval-changed", {
        conversationId: "99999999-0000-4000-8000-000000000099",
        rootConversationId: "99999999-0000-4000-8000-000000000099",
      });
    });
    await act(async () => undefined);
    expect(pluginGateway.pending).toHaveBeenCalledTimes(1);
    expect(docGateway.pending).toHaveBeenCalledTimes(1);

    // Event targeting a subagent whose rootConversationId matches PARENT_ID refreshes immediately.
    docList.current = [makeDocReq({ id: "d-event-1", sourceSubagentTitle: "画像子代理" })];
    await act(async () => {
      emitPlatformEvent("research-assistant:agent-plugin-tool-approval-changed", {
        conversationId: SUB_B_ID,
        rootConversationId: PARENT_ID,
      });
    });
    await act(async () => undefined);
    expect(pluginGateway.pending).toHaveBeenCalledTimes(2);
    expect(docGateway.pending).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain("用户研究画像");

    // Window focus acts as a safety-net refresh.
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    await act(async () => undefined);
    expect(pluginGateway.pending).toHaveBeenCalledTimes(3);
    expect(docGateway.pending).toHaveBeenCalledTimes(3);
  });
});
