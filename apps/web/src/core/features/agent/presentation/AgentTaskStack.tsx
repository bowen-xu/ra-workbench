import { ControlHint } from "../../../public/overlay";
import { Maximize2, Pause, Play, Trash2 } from "lucide-react";
import { useState } from "react";
import { Dialog } from "../../../public/overlay";
import type { AgentInputQueueProps } from "./AgentInputQueue";
import { AgentInputQueue } from "./AgentInputQueue";
import "./AgentTaskStack.css";

export type AgentGoalState = "idle" | "running" | "paused";

export interface AgentGoal {
  readonly text: string;
  readonly state: AgentGoalState;
  readonly onDelete?: () => void;
  readonly onToggle?: () => void;
  readonly onEdit?: (text: string) => void;
  readonly statusDescription?: string;
}

export interface AgentTaskStackProps {
  /** The queue is supplied by either the durable runtime or a mock gateway. */
  readonly queue?: AgentInputQueueProps;
  /** The active goal is supplied by either the durable runtime or a mock gateway. */
  readonly goal?: AgentGoal;
}

function goalStateLabel(state: AgentGoalState): string {
  return state === "paused" ? "暂停目标" : "追求目标";
}

function AgentGoalRow({ goal }: { readonly goal: AgentGoal }): React.JSX.Element {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(goal.text);
  const canEdit = goal.onEdit !== undefined;

  function openEditor(): void {
    setDraft(goal.text);
    setEditing(true);
  }

  function closeEditor(): void {
    setEditing(false);
    setDraft(goal.text);
  }

  function saveEditor(): void {
    const next = draft.trim();
    if (!next || !goal.onEdit) return;
    goal.onEdit(next);
    setEditing(false);
  }

  return <>
    <div className="agent-goal" data-goal-state={goal.state}>
      <span aria-hidden="true" className={`agent-goal-status-dot${goal.state === "running" ? " running" : ""}`} />
      <strong>{goalStateLabel(goal.state)}</strong>
      <ControlHint content={goal.text}><span className="agent-goal-label">{goal.text}</span></ControlHint>
      <div className="agent-goal-actions">
        {goal.onDelete && <button aria-label="删除目标" className="agent-goal-action" onClick={goal.onDelete}  type="button"><Trash2 aria-hidden="true" size={15} /></button>}
        {goal.onToggle && <button aria-label={goal.state === "running" ? "暂停目标" : "开始目标"} className="agent-goal-action" onClick={goal.onToggle}  type="button">{goal.state === "running" ? <Pause aria-hidden="true" size={15} /> : <Play aria-hidden="true" size={15} />}</button>}
        {canEdit && <button aria-label="编辑目标" className="agent-goal-action" onClick={openEditor}  type="button"><Maximize2 aria-hidden="true" size={15} /></button>}
      </div>
    </div>
    {editing && <Dialog open portal backdrop={false} hideOnInteractOutside={false} onClose={closeEditor}
      aria-labelledby="agent-goal-dialog-title" className="agent-goal-modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) closeEditor(); }}>
      <div className="agent-goal-modal">
        <h2 id="agent-goal-dialog-title">编辑目标</h2>
        <label htmlFor="agent-goal-editor">目标内容</label>
        <input id="agent-goal-editor" aria-label="目标内容" autoFocus value={draft} onChange={(event) => setDraft(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter" && !event.nativeEvent.isComposing) saveEditor(); }} />
        {goal.statusDescription && <p>{goal.statusDescription}</p>}
        <div className="agent-goal-modal-actions">
          <button type="button" onClick={closeEditor}>取消</button>
          <button type="button" disabled={!draft.trim()} onClick={saveEditor}>保存</button>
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
  const state=queue?.state, compaction=queue?.compaction;
  const executing=compaction?.state === "pending" ? compaction.inputId ?? compaction.requestId : undefined;
  const showQueue=!!queue && !!state && (state.error !== null || state.uncertain
    || !!state.queue?.inputs.some(input=>input.inputId !== executing && !queue.hiddenInputIds?.includes(input.inputId)
      && !(queue.preparingStatus === "sent" && input.inputId === state.queue?.preparingInputId)));
  if (!showQueue && !goal) return null;
  return <div className={`agent-task-stack${showQueue ? " has-queue" : ""}${goal ? " has-goal" : ""}`}>
    {showQueue && queue && <AgentInputQueue {...queue} />}
    {goal && <AgentGoalRow goal={goal} />}
  </div>;
}
