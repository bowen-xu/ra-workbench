/** @vitest-environment happy-dom */

import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { AgentTaskStack } from "./AgentTaskStack";

it("uses the shared queue and goal shell for mock and production data", async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement("div");
  const root = createRoot(container);
  const onEdit = vi.fn(async () => true);
  const onDelete = vi.fn();
  const onToggle = vi.fn();
  const onGoalEdit = vi.fn();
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
    expect(container.textContent).toContain("修改当前稿件 · sn-article.tex");
    for (const label of ["删除目标", "暂停目标", "编辑目标"]) {
      const action = container.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`);
      expect(action?.parentElement?.className).toBe("agent-goal-actions");
      expect(action?.hasAttribute("title")).toBe(false);
    }
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="暂停目标"]')?.click());
    expect(onToggle).toHaveBeenCalledOnce();
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="删除目标"]')?.click());
    expect(onDelete).toHaveBeenCalledOnce();
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="编辑目标"]')?.click());
    const input = document.querySelector<HTMLInputElement>('[aria-label="目标内容"]');
    expect(input).not.toBeNull();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, "更新后的目标");
      input!.dispatchEvent(new Event("input", { bubbles: true }));
      document.querySelector<HTMLButtonElement>(".agent-goal-modal-actions button:last-child")?.click();
    });
    expect(onGoalEdit).toHaveBeenCalledWith("更新后的目标");
    await act(async () => root.render(<AgentTaskStack goal={{ text: "更新后的目标", state: "paused", onToggle }} />));
    expect(container.querySelector(".agent-goal strong")?.textContent).toBe("暂停目标");
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="开始目标"]')?.click());
    expect(onToggle).toHaveBeenCalledTimes(2);
    await act(async () => root.render(<AgentTaskStack goal={{ text: "更新后的目标", state: "idle" }} />));
    expect(container.querySelector(".agent-goal strong")?.textContent).toBe("追求目标");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it("renders extended goal statuses, usage captions, summaries, and edits token budget", async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const onEdit = vi.fn();
  const onEditBudget = vi.fn();
  const onToggle = vi.fn();
  try {
    await act(async () => root.render(<AgentTaskStack goal={{
      text: "梳理扩散模型知识体系",
      state: "blocked",
      summary: "等待用户确认公式推导深度",
      tokensUsed: 12_500,
      tokenBudget: 50_000,
      timeUsedSeconds: 125,
      onToggle,
      onEdit,
      onEditBudget,
    }} />));
    expect(container.querySelector(".agent-goal strong")?.textContent).toBe("目标受阻");
    expect(container.querySelector(".agent-goal-usage")?.textContent).toBe("12.5k / 50k tokens · 2m");
    expect(container.querySelector('[aria-label="继续目标"]')).not.toBeNull();

    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="编辑目标"]')?.click());
    const budgetInput = document.querySelector<HTMLInputElement>('[aria-label="Token 预算"]');
    expect(budgetInput?.value).toBe("50000");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(budgetInput, "120000");
      budgetInput!.dispatchEvent(new Event("input", { bubbles: true }));
      document.querySelector<HTMLButtonElement>(".agent-goal-modal-actions button:last-child")?.click();
    });
    expect(onEditBudget).toHaveBeenCalledWith(120000);
    expect(onEdit).not.toHaveBeenCalled();

    await act(async () => root.render(<AgentTaskStack goal={{ text: "预算测验", state: "budget_limited", tokensUsed: 50_000, tokenBudget: 50_000, onToggle }} />));
    expect(container.querySelector(".agent-goal strong")?.textContent).toBe("达到预算上限");

    await act(async () => root.render(<AgentTaskStack goal={{ text: "用量测验", state: "usage_limited", tokensUsed: 8_000, onToggle }} />));
    expect(container.querySelector(".agent-goal strong")?.textContent).toBe("用量受限");
    expect(container.querySelector(".agent-goal-usage")?.textContent).toBe("已用 8k tokens");

    await act(async () => root.render(<AgentTaskStack goal={{ text: "完成测验", state: "complete", summary: "已生成 4 个演化节点", onDelete: vi.fn() }} />));
    expect(container.querySelector(".agent-goal strong")?.textContent).toBe("目标已完成");
    expect(container.querySelector('[aria-label="继续目标"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
