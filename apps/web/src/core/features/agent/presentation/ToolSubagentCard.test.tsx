// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SubagentOpenContext, type SubagentStatus } from "./SubagentOpenContext";
import { ToolActivityHistoryRow } from "./ToolActivityHistoryRow";
import {
  isSubagentRowExpandable,
  isSubagentToolRow,
  subagentDirectTargetId,
  ToolSubagentCard,
} from "./ToolSubagentCard";
import { toolActivityRows, toolActivitySummary } from "./toolActivityModel";

describe("ToolSubagentCard and subagent activity rows", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  it("renders spawn, send_input, and single-target wait rows as direct links with live status and hides execution details", async () => {
    const onOpenSubagent = vi.fn();
    const agentId = "11111111-2222-4333-8444-555555555555";
    const rows = toolActivityRows([
      {
        callId: "c1",
        type: "tool-call",
        name: "research_spawn_agent",
        content: JSON.stringify({
          title: "精读第 1-3 章",
          message: "提取老虎机与有限 MDP 全部核心概念与公式。",
          agentType: "explorer",
          focus: { startPage: 1, endPage: 78 },
        }),
      },
      {
        callId: "c1",
        type: "tool-result",
        name: "research_spawn_agent",
        content: JSON.stringify({
          agentId,
          title: "精读第 1-3 章",
          agentType: "explorer",
          status: "running",
          focusSummary: "Reinforcement Learning (p. 1–78)",
        }),
      },
      {
        callId: "c2",
        type: "tool-call",
        name: "research_send_input",
        content: JSON.stringify({ agentId, message: "补充核对边界条件与公式推导。" }),
      },
      {
        callId: "c2",
        type: "tool-result",
        name: "research_send_input",
        content: JSON.stringify({ agentId, title: "精读第 1-3 章", delivery: "steered" }),
      },
      {
        callId: "c3",
        type: "tool-call",
        name: "research_wait_agent",
        content: JSON.stringify({ ids: [agentId] }),
      },
      {
        callId: "c3",
        type: "tool-result",
        name: "research_wait_agent",
        content: JSON.stringify({
          timedOut: false,
          interruptedByUserInput: false,
          agents: [
            {
              agentId,
              title: "精读第 1-3 章",
              agentType: "explorer",
              focusSummary: "Reinforcement Learning (p. 1–78)",
              status: "completed",
              modelCalls: 2,
              toolCalls: 3,
              output: "### 技术提取档案\n- **贝尔曼方程 (Bellman Equation)**: 递归自洽价值关系。",
            },
          ],
        }),
      },
      {
        callId: "c4",
        type: "tool-call",
        name: "research_close_agent",
        content: JSON.stringify({ ids: [agentId] }),
      },
      {
        callId: "c4",
        type: "tool-result",
        name: "research_close_agent",
        content: JSON.stringify({ closedIds: [agentId], openSlotsUsed: 0, maxOpenSlots: 6 }),
      },
    ]);

    expect(rows).toHaveLength(4);
    expect(rows.every(isSubagentToolRow)).toBe(true);
    expect(subagentDirectTargetId(rows[0]!)).toBe(agentId);
    expect(subagentDirectTargetId(rows[1]!)).toBe(agentId);
    expect(subagentDirectTargetId(rows[2]!)).toBe(agentId);
    expect(subagentDirectTargetId(rows[3]!)).toBeNull();
    expect(isSubagentRowExpandable(rows[0]!)).toBe(false);
    expect(isSubagentRowExpandable(rows[1]!)).toBe(false);
    expect(isSubagentRowExpandable(rows[2]!)).toBe(false);
    expect(isSubagentRowExpandable(rows[3]!)).toBe(false);
    expect(toolActivitySummary(rows)).toBe("协同子智能体");

    const statusById = new Map<string, SubagentStatus>([[agentId, "running"]]);
    await act(async () => {
      root.render(
        <SubagentOpenContext.Provider value={{ onOpen: onOpenSubagent, statusById }}>
          <ToolActivityHistoryRow row={rows[0]!} />
          <ToolActivityHistoryRow row={rows[1]!} />
          <ToolActivityHistoryRow row={rows[2]!} />
          <ToolActivityHistoryRow row={rows[3]!} />
        </SubagentOpenContext.Provider>,
      );
    });

    // Live running status reflected on direct subagent link rows.
    const rowWrappers = [...container.querySelectorAll<HTMLElement>(".tool-history-row")];
    expect(rowWrappers[0]?.dataset.toolStatus).toBe("running");
    expect(rowWrappers[0]?.querySelector(".spinning")).not.toBeNull();
    // research_close_agent stays a compact static row with no expandable details.
    expect(container.querySelectorAll("details")).toHaveLength(0);
    expect(container.querySelectorAll(".tool-history-static-summary")).toHaveLength(1);

    // No execution details (model/tool counts, prompts, embedded markdown reports) leak into main chat.
    expect(container.textContent).not.toContain("2 模型");
    expect(container.textContent).not.toContain("3 工具");
    expect(container.textContent).not.toContain("贝尔曼方程");
    expect(container.textContent).not.toContain("提取老虎机");

    // All three direct-link rows (spawn, send_input, single-target wait) open the subagent on click.
    const directButtons = [...container.querySelectorAll<HTMLButtonElement>(".tool-history-subagent-link")];
    expect(directButtons).toHaveLength(3);
    for (const button of directButtons) {
      await act(async () => button.click());
    }
    expect(onOpenSubagent).toHaveBeenCalledTimes(3);
    expect(onOpenSubagent).toHaveBeenNthCalledWith(1, agentId);
    expect(onOpenSubagent).toHaveBeenNthCalledWith(2, agentId);
    expect(onOpenSubagent).toHaveBeenNthCalledWith(3, agentId);

    // Live transition to recovery_required updates row status to error.
    const errorStatusById = new Map<string, SubagentStatus>([[agentId, "recovery_required"]]);
    await act(async () => {
      root.render(
        <SubagentOpenContext.Provider value={{ onOpen: onOpenSubagent, statusById: errorStatusById }}>
          <ToolActivityHistoryRow row={rows[0]!} />
        </SubagentOpenContext.Provider>,
      );
    });
    expect(container.querySelector<HTMLElement>(".tool-history-row")?.dataset.toolStatus).toBe("error");
    expect(container.querySelector(".spinning")).toBeNull();
  });

  it("expands multi-subagent wait_agent into minimal clickable trace rows without model/tool counts or reports", async () => {
    const onOpenSubagent = vi.fn();
    const agentA = "11111111-2222-4333-8444-555555555551";
    const agentB = "11111111-2222-4333-8444-555555555552";
    const rows = toolActivityRows([
      {
        callId: "w1",
        type: "tool-call",
        name: "research_wait_agent",
        content: JSON.stringify({ ids: [agentA, agentB] }),
      },
      {
        callId: "w1",
        type: "tool-result",
        name: "research_wait_agent",
        content: JSON.stringify({
          timedOut: true,
          agents: [
            {
              agentId: agentA,
              title: "定理核对",
              focusSummary: "section-3.md",
              status: "completed",
              modelCalls: 3,
              toolCalls: 5,
              output: "### 详细结论\n不应在主对话中展开的完整报告。",
            },
            {
              agentId: agentB,
              title: "边界用例排查",
              focusSummary: "hbs-review.md",
              status: "running",
              modelCalls: 2,
              toolCalls: 4,
              output: "",
            },
          ],
        }),
      },
    ]);

    expect(rows).toHaveLength(1);
    expect(subagentDirectTargetId(rows[0]!)).toBeNull();
    expect(isSubagentRowExpandable(rows[0]!)).toBe(true);

    // Raw function provider value remains backwards-compatible.
    await act(async () => {
      root.render(
        <SubagentOpenContext.Provider value={onOpenSubagent}>
          <ToolActivityHistoryRow row={rows[0]!} />
        </SubagentOpenContext.Provider>,
      );
    });

    const details = container.querySelector<HTMLDetailsElement>("details.tool-history-row");
    expect(details).not.toBeNull();
    expect(container.textContent).toContain("定理核对");
    expect(container.textContent).toContain("section-3.md");
    expect(container.textContent).toContain("边界用例排查");
    expect(container.textContent).not.toContain("3 模型");
    expect(container.textContent).not.toContain("5 工具");
    expect(container.textContent).not.toContain("不应在主对话中展开的完整报告");

    const traceButtons = [...container.querySelectorAll<HTMLButtonElement>(".agent-subagent-trace-row")];
    expect(traceButtons).toHaveLength(2);
    await act(async () => traceButtons[0]!.click());
    await act(async () => traceButtons[1]!.click());
    expect(onOpenSubagent).toHaveBeenNthCalledWith(1, agentA);
    expect(onOpenSubagent).toHaveBeenNthCalledWith(2, agentB);

    // Direct ToolSubagentCard on close_agent returns null.
    const [closeRow] = toolActivityRows([
      {
        callId: "cl1",
        type: "tool-call",
        name: "research_close_agent",
        content: JSON.stringify({ ids: [agentA] }),
      },
      {
        callId: "cl1",
        type: "tool-result",
        name: "research_close_agent",
        content: JSON.stringify({ closedIds: [agentA] }),
      },
    ]);
    await act(async () => {
      root.render(
        <SubagentOpenContext.Provider value={onOpenSubagent}>
          <ToolSubagentCard row={closeRow!} />
        </SubagentOpenContext.Provider>,
      );
    });
    expect(container.innerHTML).toBe("");
  });
});
