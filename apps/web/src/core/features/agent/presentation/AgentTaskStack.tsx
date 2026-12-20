import { ControlHint } from "../../../public/overlay";
import { notify } from "../../../public/feedback";
import { openTextDocument } from "../../../public/textEditor";
import { Maximize2, Pause, Play, Trash } from "lucide-react";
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
  readonly onEdit?: (text: string) => void | Promise<void>;
  readonly onOpenEditor?: () => void;
  readonly statusDescription?: string;
  readonly summary?: string | null;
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
    case "budget_limited":
      return "暂停目标";
    case "blocked":
      return "目标受阻";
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
  if (state === "paused" || state === "blocked" || state === "budget_limited" || state === "usage_limited") return "继续目标";
  return "开始目标";
}

function AgentGoalRow({ goal }: {
  readonly goal: AgentGoal;
}): React.JSX.Element {
  const canEdit = goal.onOpenEditor !== undefined || goal.onEdit !== undefined;
  const hasActions = goal.onDelete !== undefined || goal.onToggle !== undefined || canEdit;
  const toggleLabel = goalToggleLabel(goal.state);

  function openEditor(): void {
    if (goal.onOpenEditor) {
      goal.onOpenEditor();
      return;
    }
    const onEdit = goal.onEdit;
    if (!onEdit) {
      return;
    }
    const opened = openTextDocument({
      id: "goal:active",
      path: "目标 · 当前对话.md",
      title: "目标 · 当前对话",
      content: goal.text,
      baseline: goal.text,
      save: async (content) => {
        const next = content.trim();
        if (!next) {
          throw new Error("目标内容不能为空。");
        }
        await onEdit(next);
      },
    });
    if (!opened) {
      notify.error("无法打开目标编辑器标签页。");
    }
  }

  return (
    <div className="agent-goal" data-goal-state={goal.state}>
      <span aria-hidden="true" className={`agent-goal-status-dot${goal.state === "running" ? " running" : ""}`} />
      <strong>{goalStateLabel(goal.state)}</strong>
      <span className="agent-goal-label">{goal.text}</span>
      {hasActions && (
        <div className="agent-goal-actions">
          {goal.onDelete && (
            <ControlHint content="删除目标">
              <button aria-label="删除目标" className="agent-goal-action" onClick={goal.onDelete} type="button">
                <Trash aria-hidden="true" size={15} />
              </button>
            </ControlHint>
          )}
          {goal.onToggle && (
            <ControlHint content={toggleLabel}>
              <button aria-label={toggleLabel} className="agent-goal-action" onClick={goal.onToggle} type="button">
                {goal.state === "running" ? <Pause aria-hidden="true" size={15} /> : <Play aria-hidden="true" size={15} />}
              </button>
            </ControlHint>
          )}
          {canEdit && (
            <ControlHint content="编辑目标">
              <button aria-label="编辑目标" className="agent-goal-action" onClick={openEditor} type="button">
                <Maximize2 aria-hidden="true" size={15} />
              </button>
            </ControlHint>
          )}
        </div>
      )}
    </div>
  );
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
