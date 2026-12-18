import { ControlHint } from "../../../public/overlay";
import { Maximize2, Pause, Play, Trash } from "lucide-react";
import { useState } from "react";
import { Dialog } from "../../../public/overlay";
import type { AgentInputQueueProps } from "./AgentInputQueue";
import { AgentInputQueue } from "./AgentInputQueue";
import "./AgentTaskStack.css";

export type AgentGoalState =
  | "idle"
  | "running"
  | "paused"
  | "blocked"
  | "budget_limited"
  | "usage_limited"
  | "complete";

export interface AgentGoal {
  readonly text: string;
  readonly state: AgentGoalState;
  readonly onDelete?: () => void;
  readonly onToggle?: () => void;
  readonly onEdit?: (text: string) => void;
  readonly onEditBudget?: (tokenBudget: number | null) => void;
  readonly statusDescription?: string;
  readonly summary?: string | null;
  readonly tokenBudget?: number | null;
  readonly tokensUsed?: number;
  readonly timeUsedSeconds?: number;
  readonly continuationCount?: number;
  readonly maxContinuations?: number;
}

export interface AgentTaskStackProps {
  /** The queue is supplied by either the durable runtime or a mock gateway. */
  readonly queue?: AgentInputQueueProps;
  /** The active goal is supplied by either the durable runtime or a mock gateway. */
  readonly goal?: AgentGoal;
}

function goalStateLabel(state: AgentGoalState): string {
  switch (state) {
    case "paused":
      return "暂停目标";
    case "blocked":
      return "目标受阻";
    case "budget_limited":
      return "达到预算上限";
    case "usage_limited":
      return "用量受限";
    case "complete":
      return "目标已完成";
    case "idle":
    case "running":
      return "追求目标";
  }
}

function goalToggleLabel(state: AgentGoalState): string {
  if (state === "running") return "暂停目标";
  if (state === "blocked" || state === "budget_limited" || state === "usage_limited") return "继续目标";
  return "开始目标";
}

function formatGoalTokens(count: number): string {
  if (count >= 1_000_000) {
    const millions = count / 1_000_000;
    return `${millions >= 10 ? Math.round(millions) : millions.toFixed(1)}M`;
  }
  if (count >= 1_000) {
    const thousands = count / 1_000;
    return `${thousands >= 100 ? Math.round(thousands) : Number(thousands.toFixed(1))}k`;
  }
  return `${Math.round(count)}`;
}

function formatGoalDuration(seconds: number): string {
  if (seconds >= 3600) {
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    return minutes > 0 ? `${hours}h${minutes}m` : `${hours}h`;
  }
  if (seconds >= 60) {
    return `${Math.floor(seconds / 60)}m`;
  }
  return `${Math.max(1, Math.round(seconds))}s`;
}

function formatGoalUsageCaption(goal: AgentGoal): string | null {
  const used = typeof goal.tokensUsed === "number" && goal.tokensUsed > 0 ? goal.tokensUsed : 0;
  const budget = typeof goal.tokenBudget === "number" && goal.tokenBudget > 0 ? goal.tokenBudget : null;
  const elapsed = typeof goal.timeUsedSeconds === "number" && goal.timeUsedSeconds > 0 ? goal.timeUsedSeconds : 0;
  const parts: string[] = [];
  if (used > 0 && budget !== null) {
    parts.push(`${formatGoalTokens(used)} / ${formatGoalTokens(budget)} tokens`);
  } else if (used > 0) {
    parts.push(`已用 ${formatGoalTokens(used)} tokens`);
  } else if (budget !== null) {
    parts.push(`预算 ${formatGoalTokens(budget)} tokens`);
  }
  if (elapsed > 0) {
    parts.push(parts.length > 0 ? formatGoalDuration(elapsed) : `已用 ${formatGoalDuration(elapsed)}`);
  }
  return parts.length > 0 ? parts.join(" · ") : null;
}

function AgentGoalRow({ goal }: {
  readonly goal: AgentGoal;
}): React.JSX.Element {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(goal.text);
  const [budgetDraft, setBudgetDraft] = useState(
    goal.tokenBudget != null && goal.tokenBudget > 0 ? String(goal.tokenBudget) : "",
  );
  const canEdit = goal.onEdit !== undefined || goal.onEditBudget !== undefined;
  const usageCaption = formatGoalUsageCaption(goal);
  const summaryText = goal.summary?.trim() || "";
  const hintContent = summaryText && summaryText !== goal.text
    ? `${goal.text}\n${summaryText}`
    : goal.text;
  function openEditor(): void {
    setDraft(goal.text);
    setBudgetDraft(goal.tokenBudget != null && goal.tokenBudget > 0 ? String(goal.tokenBudget) : "");
    setEditing(true);
  }
  function closeEditor(): void {
    setEditing(false);
    setDraft(goal.text);
    setBudgetDraft(goal.tokenBudget != null && goal.tokenBudget > 0 ? String(goal.tokenBudget) : "");
  }
  function parsedBudgetValue(): { readonly valid: boolean; readonly value: number | null } {
    const trimmed = budgetDraft.trim();
    if (!trimmed) return { valid: true, value: null };
    const numeric = Number(trimmed);
    if (!Number.isFinite(numeric) || numeric <= 0) {
      return { valid: false, value: null };
    }
    return { valid: true, value: Math.round(numeric) };
  }
  const budgetState = parsedBudgetValue();
  const canSave = draft.trim().length > 0 && (goal.onEditBudget === undefined || budgetState.valid);
  function saveEditor(): void {
    const next = draft.trim();
    if (!next)
      return;
    const budget = parsedBudgetValue();
    if (goal.onEditBudget && !budget.valid)
      return;
    if (goal.onEdit && (next !== goal.text || !goal.onEditBudget)) {
      goal.onEdit(next);
    }
    if (goal.onEditBudget) {
      const currentBudget = goal.tokenBudget != null && goal.tokenBudget > 0 ? goal.tokenBudget : null;
      if (budget.value !== currentBudget) {
        goal.onEditBudget(budget.value);
      }
    }
    setEditing(false);
  }
  return <>
  <div className="agent-goal" data-goal-state={goal.state}>
    <span aria-hidden="true" className={`agent-goal-status-dot${goal.state === "running" ? " running" : ""}`}/>
    <strong>{goalStateLabel(goal.state)}</strong>
    <ControlHint content={hintContent}><span className="agent-goal-label">{goal.text}</span></ControlHint>
    {usageCaption && <span className="agent-goal-usage">{usageCaption}</span>}
    <div className="agent-goal-actions">
    {goal.onDelete && <button aria-label="删除目标" className="agent-goal-action" onClick={goal.onDelete} type="button"><Trash aria-hidden="true" size={15}/></button>}
    {goal.onToggle && <button aria-label={goalToggleLabel(goal.state)} className="agent-goal-action" onClick={goal.onToggle} type="button">{goal.state === "running" ? <Pause aria-hidden="true" size={15}/> : <Play aria-hidden="true" size={15}/>}</button>}
    {canEdit && <button aria-label="编辑目标" className="agent-goal-action" onClick={openEditor} type="button"><Maximize2 aria-hidden="true" size={15}/></button>}
    </div>
  </div>
  {editing && <Dialog open portal backdrop={false} hideOnInteractOutside={false} onClose={closeEditor} aria-labelledby="agent-goal-dialog-title" className="agent-goal-modal-backdrop" onMouseDown={(event) => {
      if (event.target === event.currentTarget)
        closeEditor();
    }}>
    <div className="agent-goal-modal">
    <h2 id="agent-goal-dialog-title">编辑目标</h2>
    <label htmlFor="agent-goal-editor">目标内容</label>
    <input id="agent-goal-editor" aria-label="目标内容" autoFocus value={draft} onChange={(event) => setDraft(event.target.value)} onKeyDown={(event) => {
      if (event.key === "Enter" && !event.nativeEvent.isComposing)
        saveEditor();
    }}/>
    {goal.onEditBudget && <div className="agent-goal-modal-field">
      <label htmlFor="agent-goal-budget-editor">Token 预算（可选）</label>
      <input id="agent-goal-budget-editor" aria-label="Token 预算" inputMode="numeric" placeholder="不限（例如 200000）" value={budgetDraft} onChange={(event) => setBudgetDraft(event.target.value)} onKeyDown={(event) => {
        if (event.key === "Enter" && !event.nativeEvent.isComposing)
          saveEditor();
      }}/>
    </div>}
    {usageCaption && <p>{usageCaption}{typeof goal.continuationCount === "number" && typeof goal.maxContinuations === "number" && goal.continuationCount > 0 ? ` · 已续跑 ${goal.continuationCount}/${goal.maxContinuations} 轮` : ""}</p>}
    {goal.statusDescription && <p>{goal.statusDescription}</p>}
    {summaryText && summaryText !== goal.statusDescription && <p>{summaryText}</p>}
    <div className="agent-goal-modal-actions">
      <button type="button" onClick={closeEditor}>取消</button>
      <button type="button" disabled={!canSave} onClick={saveEditor}>保存</button>
    </div>
    </div>
  </Dialog>}
  </>;
}
/**
 * Shared queue/goal presentation used by the real writing runtime and its
 * mock-data preview. Only the queue and goal gateways differ between them.
 */
export function AgentTaskStack({ queue, goal }: AgentTaskStackProps): React.JSX.Element | null {
  const state = queue?.state, compaction = queue?.compaction;
  const executing = compaction?.state === "pending" ? compaction.inputId ?? compaction.requestId : undefined;
  const showQueue = !!queue && !!state && (state.error !== null || state.uncertain
    || !!state.queue?.inputs.some(input => input.inputId !== executing && !queue.hiddenInputIds?.includes(input.inputId)
      && !(queue.preparingStatus === "sent" && input.inputId === state.queue?.preparingInputId)));
  if (!showQueue && !goal)
    return null;
  return <div className={`agent-task-stack${showQueue ? " has-queue" : ""}${goal ? " has-goal" : ""}`}>
  {showQueue && queue && <AgentInputQueue {...queue}/>}
  {goal && <AgentGoalRow goal={goal}/>}
  </div>;
}
