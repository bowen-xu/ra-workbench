/** @vitest-environment happy-dom */

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { OPEN_TEXT_DOCUMENT, type TextDocumentRequest } from "../../../components/text-editor/textDocumentEvents";
import { notify } from "../../../public/feedback";
import { AgentTaskStack } from "./AgentTaskStack";

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("uses the shared queue and goal shell, opens the general text editor tab, and shows ControlHints only on action buttons", async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const onEdit = vi.fn(async () => true);
  const onDelete = vi.fn();
  const onToggle = vi.fn();
  const onGoalEdit = vi.fn(async () => undefined);
  const notifyErrorSpy = vi.spyOn(notify, "error").mockImplementation(() => "");
  const openedRequests: TextDocumentRequest[] = [];
  const handleOpenTextDocument = (event: Event) => {
    event.preventDefault();
    openedRequests.push((event as CustomEvent<TextDocumentRequest>).detail);
  };
  window.addEventListener(OPEN_TEXT_DOCUMENT, handleOpenTextDocument);
  const state = {
    queue: {
      schemaVersion: 1 as const,
      conversationId: "conversation",
      resourceId: "workspace",
      revision: 1,
      paused: false,
      preparingInputId: null,
      inputs: [{ inputId: "one", text: "修改当前稿件" }],
    },
    editing: false,
    loading: false,
    uncertain: false,
    error: null,
  };
  try {
    await act(async () => root.render(<AgentTaskStack
      queue={{ state, disabled: false, onEdit, onReload: vi.fn(), onRetry: vi.fn() }}
      goal={{ text: "修改当前稿件 · sn-article.tex", state: "running", onDelete, onToggle, onEdit: onGoalEdit }} />));
    expect(container.querySelector(".agent-task-stack.has-goal")).not.toBeNull();
    expect(container.querySelector(".agent-input-queue")).not.toBeNull();
    expect(container.querySelector(".agent-goal")).not.toBeNull();
    expect(container.querySelector(".agent-goal strong")?.textContent).toBe("追求目标");
    expect(container.querySelector(".agent-goal-usage")).toBeNull();

    // Requirement 1: hovering over the goal label must NOT show any tooltip
    const labelEl = container.querySelector<HTMLElement>(".agent-goal-label")!;
    expect(labelEl.textContent).toBe("修改当前稿件 · sn-article.tex");
    expect(labelEl.hasAttribute("title")).toBe(false);
    await act(async () => {
      labelEl.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      labelEl.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(document.querySelector('[role="tooltip"]:not([hidden])')).toBeNull();

    // Requirement 3: all 3 action buttons have ControlHint tooltips and zero native title attributes
    for (const label of ["删除目标", "暂停目标", "编辑目标"]) {
      const action = container.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!;
      expect(action.parentElement?.className).toBe("agent-goal-actions");
      expect(action.hasAttribute("title")).toBe(false);
      await act(async () => {
        action.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
        action.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
        await vi.advanceTimersByTimeAsync(350);
      });
      const tooltip = document.querySelector('[role="tooltip"]:not([hidden])');
      expect(tooltip?.textContent).toBe(label);
      await act(async () => {
        action.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body }));
        await vi.advanceTimersByTimeAsync(50);
      });
      expect(document.querySelector('[role="tooltip"]:not([hidden])')).toBeNull();
    }

    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="暂停目标"]')?.click());
    expect(onToggle).toHaveBeenCalledOnce();
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="删除目标"]')?.click());
    expect(onDelete).toHaveBeenCalledOnce();

    // Requirement 4: clicking "编辑目标" opens the general TextEditor tab (manual save only), no modal
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="编辑目标"]')?.click());
    expect(document.querySelector(".agent-goal-modal")).toBeNull();
    expect(openedRequests).toHaveLength(1);
    const request = openedRequests[0]!;
    expect(request.content).toBe("修改当前稿件 · sn-article.tex");
    expect(request.baseline).toBe("修改当前稿件 · sn-article.tex");
    expect(onGoalEdit).not.toHaveBeenCalled();
    await expect(request.save!("   ", request.baseline!)).rejects.toThrow("目标内容不能为空");
    await request.save!("  更新后的目标  ", request.baseline!);
    expect(onGoalEdit).toHaveBeenCalledWith("更新后的目标");

    // If no text-document host accepts the event, report a clear error toast
    window.removeEventListener(OPEN_TEXT_DOCUMENT, handleOpenTextDocument);
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="编辑目标"]')?.click());
    expect(notifyErrorSpy).toHaveBeenCalledWith("无法打开目标编辑器标签页。");

    // When onOpenEditor is supplied directly, invoke it instead of default openTextDocument
    const onOpenEditor = vi.fn();
    await act(async () => root.render(<AgentTaskStack goal={{ text: "自定义打开器", state: "running", onOpenEditor }} />));
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="编辑目标"]')?.click());
    expect(onOpenEditor).toHaveBeenCalledOnce();

    await act(async () => root.render(<AgentTaskStack goal={{ text: "更新后的目标", state: "paused", onToggle }} />));
    expect(container.querySelector(".agent-goal strong")?.textContent).toBe("暂停目标");
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="继续目标"]')?.click());
    expect(onToggle).toHaveBeenCalledTimes(2);

    // No action callbacks -> no .agent-goal-actions overlay at all
    await act(async () => root.render(<AgentTaskStack goal={{ text: "更新后的目标", state: "idle" }} />));
    expect(container.querySelector(".agent-goal strong")?.textContent).toBe("追求目标");
    expect(container.querySelector(".agent-goal-actions")).toBeNull();
  } finally {
    window.removeEventListener(OPEN_TEXT_DOCUMENT, handleOpenTextDocument);
    await act(async () => root.unmount());
    container.remove();
  }
});

it("handles extended and legacy goal statuses gracefully without forced token budget UI", async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const onToggle = vi.fn();
  try {
    await act(async () => root.render(<AgentTaskStack goal={{
      text: "梳理扩散模型知识体系",
      state: "blocked",
      summary: "等待用户确认公式推导深度",
      tokensUsed: 12_500,
      timeUsedSeconds: 125,
      onToggle,
    }} />));
    expect(container.querySelector(".agent-goal strong")?.textContent).toBe("目标受阻");
    expect(container.querySelector(".agent-goal-usage")).toBeNull();
    expect(container.querySelector('[aria-label="继续目标"]')).not.toBeNull();

    // Legacy budget_limited rows render cleanly without budget limit copy and remain resumable
    await act(async () => root.render(<AgentTaskStack goal={{ text: "遗留预算状态", state: "budget_limited", tokensUsed: 50_000, onToggle }} />));
    expect(container.querySelector(".agent-goal strong")?.textContent).toBe("暂停目标");
    expect(container.querySelector(".agent-goal-usage")).toBeNull();
    expect(container.querySelector('[aria-label="继续目标"]')).not.toBeNull();

    await act(async () => root.render(<AgentTaskStack goal={{ text: "用量测验", state: "usage_limited", tokensUsed: 8_000, onToggle }} />));
    expect(container.querySelector(".agent-goal strong")?.textContent).toBe("用量受限");
    expect(container.querySelector(".agent-goal-usage")).toBeNull();

    await act(async () => root.render(<AgentTaskStack goal={{ text: "完成测验", state: "complete", summary: "已生成 4 个演化节点", onDelete: vi.fn() }} />));
    expect(container.querySelector(".agent-goal strong")?.textContent).toBe("目标已完成");
    expect(container.querySelector('[aria-label="继续目标"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
