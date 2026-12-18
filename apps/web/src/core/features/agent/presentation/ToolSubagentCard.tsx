import { AlertCircle, Bot, Check, LoaderCircle } from "lucide-react";
import { ControlHint } from "../../../public/overlay";
import { useOpenSubagent, useSubagentStatus } from "./SubagentOpenContext";
import type { ToolActivityRow } from "./toolActivityModel";

const SUBAGENT_TOOL_NAMES = new Set([
  "research_spawn_agent",
  "research_wait_agent",
  "research_send_input",
  "research_close_agent",
]);

function parseJsonObject(raw: string | undefined): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function parseWaitAgents(resObj: Record<string, unknown> | null): readonly Record<string, unknown>[] {
  return Array.isArray(resObj?.agents)
    ? resObj.agents.filter(
        (item): item is Record<string, unknown> =>
          Boolean(item) && typeof item === "object" && !Array.isArray(item),
      )
    : [];
}

export function isSubagentToolRow(row: ToolActivityRow): boolean {
  const name = row.call?.name ?? row.result?.name;
  return typeof name === "string" && SUBAGENT_TOOL_NAMES.has(name);
}

/** Returns the target subagent conversation ID when a subagent tool row resolves to one navigable subagent. */
export function subagentDirectTargetId(row: ToolActivityRow): string | null {
  if (row.result?.error) return null;
  const name = row.call?.name ?? row.result?.name;
  if (name === "research_spawn_agent") {
    const resObj = parseJsonObject(row.result?.content);
    return typeof resObj?.agentId === "string" && resObj.agentId.trim() ? resObj.agentId.trim() : null;
  }
  if (name === "research_send_input") {
    const resObj = parseJsonObject(row.result?.content);
    if (typeof resObj?.agentId === "string" && resObj.agentId.trim()) return resObj.agentId.trim();
    const callObj = parseJsonObject(row.call?.content);
    return typeof callObj?.agentId === "string" && callObj.agentId.trim() ? callObj.agentId.trim() : null;
  }
  if (name === "research_wait_agent") {
    const resObj = parseJsonObject(row.result?.content);
    if (resObj && Array.isArray(resObj.agents)) {
      const agents = parseWaitAgents(resObj);
      if (agents.length !== 1) return null;
      const id = agents[0]?.agentId;
      return typeof id === "string" && id.trim() ? id.trim() : null;
    }
    const callObj = parseJsonObject(row.call?.content);
    const ids = Array.isArray(callObj?.ids)
      ? callObj.ids.filter((id): id is string => typeof id === "string" && id.trim().length > 0)
      : [];
    return ids.length === 1 ? ids[0]!.trim() : null;
  }
  return null;
}

/** Only multi-subagent wait rows or errored subagent results expand an inline disclosure in main chat. */
export function isSubagentRowExpandable(row: ToolActivityRow): boolean {
  if (!isSubagentToolRow(row)) return false;
  if (row.result?.error) return true;
  const name = row.call?.name ?? row.result?.name;
  if (name === "research_wait_agent") {
    const resObj = parseJsonObject(row.result?.content);
    return parseWaitAgents(resObj).length > 1;
  }
  return false;
}

function SubagentTraceRow({
  agentId,
  title,
  fallbackStatus,
  focusSummary,
}: {
  readonly agentId: string | null;
  readonly title: string;
  readonly fallbackStatus?: string | undefined;
  readonly focusSummary?: string | null | undefined;
}): React.JSX.Element {
  const onOpenSubagent = useOpenSubagent();
  const liveStatus = useSubagentStatus(agentId);
  const status = liveStatus ?? fallbackStatus;

  const icon =
    status === "running" ? (
      <LoaderCircle size={14} className="spinning agent-subagent-trace-icon" aria-hidden="true" />
    ) : status === "completed" ? (
      <Check size={14} className="agent-subagent-trace-icon" aria-hidden="true" />
    ) : status === "failed" || status === "recovery_required" || status === "canceled" ? (
      <AlertCircle size={14} className="agent-subagent-trace-icon" aria-hidden="true" />
    ) : (
      <Bot size={14} className="agent-subagent-trace-icon" aria-hidden="true" />
    );

  const rowBody = (
    <>
      {icon}
      <span className="agent-subagent-trace-label">
        <span className="agent-subagent-trace-title">{title}</span>
        {focusSummary && <span className="agent-subagent-trace-meta"> · {focusSummary}</span>}
      </span>
    </>
  );

  if (agentId && onOpenSubagent) {
    return (
      <ControlHint content="进入子智能体聊天界面">
        <button type="button" className="agent-subagent-trace-row" onClick={() => onOpenSubagent(agentId)}>
          {rowBody}
        </button>
      </ControlHint>
    );
  }
  return <div className="agent-subagent-trace-line">{rowBody}</div>;
}

export function ToolSubagentCard({ row }: { readonly row: ToolActivityRow }): React.JSX.Element | null {
  const name = row.call?.name ?? row.result?.name ?? "";
  const callObj = parseJsonObject(row.call?.content);
  const resObj = parseJsonObject(row.result?.content);

  if (row.result?.error) {
    const message = typeof resObj?.error === "string" ? resObj.error : row.result.content.trim();
    if (!message) return null;
    return (
      <div className="agent-subagent-trace agent-subagent-trace-error">
        <div className="agent-subagent-trace-line">
          <AlertCircle size={14} aria-hidden="true" />
          <span>{message}</span>
        </div>
      </div>
    );
  }

  if (name === "research_spawn_agent") {
    const title =
      typeof resObj?.title === "string" && resObj.title.trim()
        ? resObj.title.trim()
        : typeof callObj?.title === "string" && callObj.title.trim()
          ? callObj.title.trim()
          : "子智能体任务";
    const agentId = typeof resObj?.agentId === "string" && resObj.agentId.trim() ? resObj.agentId.trim() : null;
    const focusSummary =
      typeof resObj?.focusSummary === "string" && resObj.focusSummary.trim() ? resObj.focusSummary.trim() : null;
    const fallbackStatus = typeof resObj?.status === "string" ? resObj.status : undefined;

    return (
      <div className="agent-subagent-trace">
        <SubagentTraceRow
          agentId={agentId}
          title={title}
          fallbackStatus={fallbackStatus}
          focusSummary={focusSummary}
        />
      </div>
    );
  }

  if (name === "research_wait_agent") {
    const agents = parseWaitAgents(resObj);
    if (agents.length === 0) return null;

    return (
      <div className="agent-subagent-trace-list">
        {agents.map((agent, idx) => {
          const agentId = typeof agent.agentId === "string" && agent.agentId.trim() ? agent.agentId.trim() : null;
          const title = typeof agent.title === "string" && agent.title.trim() ? agent.title.trim() : "子智能体";
          const status = typeof agent.status === "string" ? agent.status : undefined;
          const focusSummary =
            typeof agent.focusSummary === "string" && agent.focusSummary.trim() ? agent.focusSummary.trim() : null;

          return (
            <div className="agent-subagent-trace" key={agentId ?? `idx-${idx}`}>
              <SubagentTraceRow
                agentId={agentId}
                title={title}
                fallbackStatus={status}
                focusSummary={focusSummary}
              />
            </div>
          );
        })}
      </div>
    );
  }

  if (name === "research_send_input") {
    const agentId =
      typeof resObj?.agentId === "string" && resObj.agentId.trim()
        ? resObj.agentId.trim()
        : typeof callObj?.agentId === "string" && callObj.agentId.trim()
          ? callObj.agentId.trim()
          : null;
    const title = typeof resObj?.title === "string" && resObj.title.trim() ? resObj.title.trim() : "子智能体";

    return (
      <div className="agent-subagent-trace">
        <SubagentTraceRow agentId={agentId} title={title} />
      </div>
    );
  }

  // research_close_agent renders as a compact static tool row with no expandable card.
  return null;
}
