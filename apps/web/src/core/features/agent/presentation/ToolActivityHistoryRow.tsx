import { ControlHint } from "../../../public/overlay";
import { ScrollArea, Shimmer } from "../../../public/ui";
import { ChevronRight, LoaderCircle } from "lucide-react";
import { memo, useMemo, useRef } from "react";
import { useNestedScrollRegion } from "../../../public/layout";
import { useScrollEdges } from "../../../public/layout";
import { useAgentInlineData } from "../../../public/agentPresentation/useAgentInlineData";
import type { ToolActivityRow } from "./toolActivityModel";
import { toolCommandOutput, toolCompactTitle, toolExpandedTitle, toolPatchOutcome, toolShellInvocation } from "./toolActivityPresentation";
import { toolPatchDiffFiles } from "./toolPatchDiffModel";
import { ToolPatchDiff, ToolPatchTitle } from "./ToolPatchDiff";
import { ToolContentCard } from "./ToolContentCard";
import { ToolReadTitle } from "./ToolReadTitle";
import { ToolEditTitle } from "./ToolEditTitle";
import { ToolEditFailure } from "./ToolEditFailure";
import { useStructuredPatchDiffs } from "./useStructuredPatchDiffs";
import { ToolDiscoveryTitle } from "./ToolDiscoveryTitle";
import { toolDiscoveryDescription } from "./toolDiscoveryActivity";
import { toolReadDescription } from "./toolReadActivity";
import { ToolActivityIcon } from "./ToolActivityIcon";
import { useOpenSubagent, useSubagentStatus, type SubagentStatus } from "./SubagentOpenContext";
import { isSubagentRowExpandable, isSubagentToolRow, subagentDirectTargetId, ToolSubagentCard } from "./ToolSubagentCard";
import { useTranscriptDisclosure } from "./TranscriptDisclosureState";

function mapSubagentStatusToToolStatus(status: SubagentStatus | undefined): ToolActivityRow["status"] | undefined {
  switch (status) {
    case "running":
      return "running";
    case "completed":
      return "success";
    case "canceled":
      return "interrupted";
    case "failed":
    case "recovery_required":
      return "error";
    default:
      return undefined;
  }
}

export const ToolActivityHistoryRow = memo(function ToolActivityHistoryRow({ row, disclosureId }: {
  readonly row: ToolActivityRow;
  readonly disclosureId?: string | undefined;
}): React.JSX.Element {
  const [open, setOpen] = useTranscriptDisclosure(disclosureId ? `tool:${disclosureId}` : undefined);
  const details = useRef<HTMLDetailsElement>(null);
  const disclosureBeforeClick = useRef(false);
  const raw = useAgentInlineData(row.reads ? row.reads.map(part => ({ call: part.call, result: part.result })) : { call: row.call, result: row.result }, "tool-row-data", () => {
    if (details.current)
      details.current.open = disclosureBeforeClick.current;
  });
  const subagent = isSubagentToolRow(row);
  const onOpenSubagent = useOpenSubagent();
  const targetSubagentId = subagent ? subagentDirectTargetId(row) : null;
  const directSubagentId = targetSubagentId && onOpenSubagent ? targetSubagentId : null;
  const liveSubagentStatus = useSubagentStatus(targetSubagentId);
  const effectiveStatus: ToolActivityRow["status"] =
    subagent && row.status !== "error"
      ? (mapSubagentStatusToToolStatus(liveSubagentStatus) ?? row.status)
      : row.status;
  const effectiveRow: ToolActivityRow =
    effectiveStatus === row.status ? row : { ...row, status: effectiveStatus };
  const expandableSubagent = subagent && isSubagentRowExpandable(row);
  const shell = subagent ? undefined : toolShellInvocation(row);
  const output = shell ? toolCommandOutput(row) : undefined;
  const editOutcome = toolPatchOutcome(row);
  const displayStatus = editOutcome === "failed" ? "error" : editOutcome === "declined" ? "declined" : effectiveStatus;
  const preparedFiles = useMemo(() => toolPatchDiffFiles(row), [row.call, row.result, row.status]);
  const files = useStructuredPatchDiffs(row, preparedFiles, open);
  const contentViewport = useRef<HTMLDivElement>(null);
  const hasScrollableBody = !!shell || expandableSubagent || files.length > 0;
  useNestedScrollRegion(contentViewport, hasScrollableBody);
  const edges = useScrollEdges(contentViewport, files, open && hasScrollableBody);
  const outputText = output?.text ?? row.result?.content ?? "";
  const exitSeparator = outputText.endsWith("\n\n") ? "" : outputText.endsWith("\n") ? "\n" : "\n\n";
  const shellText = `$ ${shell ?? ""}` + (row.result ? `\n\n${outputText}${output?.exitCode !== undefined ? `${exitSeparator}exit code: ${output.exitCode}` : ""}` : "");
  const patchTitle = files.length ? <ToolPatchTitle files={files}/> : undefined;
  const readTitle = toolReadDescription(row) ? <ToolReadTitle row={row}/> : undefined;
  const editTitle = editOutcome ? <ToolEditTitle row={row} outcome={editOutcome}/> : undefined;
  const discoveryTitle = toolDiscoveryDescription(row) ? <ToolDiscoveryTitle row={row}/> : undefined;
  const icon = subagent && effectiveStatus === "running"
    ? <span className="tool-activity-icon running" data-tool-kind="subagent"><LoaderCircle className="tool-history-kind spinning" size={15} aria-hidden="true"/></span>
    : <ToolActivityIcon row={effectiveRow}/>;
  const title = <>{icon}
  <Shimmer active={effectiveStatus === "running"} className="agent-activity-title"><span className="tool-row-compact">{patchTitle ?? editTitle ?? readTitle ?? discoveryTitle ?? toolCompactTitle(effectiveRow)}</span><span className="tool-row-expanded">{patchTitle ?? editTitle ?? readTitle ?? discoveryTitle ?? toolExpandedTitle(effectiveRow)}</span></Shimmer></>;
  if (directSubagentId && onOpenSubagent) {
    const subagentStatusAria =
      liveSubagentStatus === "recovery_required"
        ? "需要恢复"
        : displayStatus === "error"
          ? "失败"
          : displayStatus === "running"
            ? "运行中"
            : displayStatus === "success"
              ? "成功"
              : "未完成";
    return <div className="tool-history-entry"><div className={`agent-activity tool-history-row ${displayStatus}`} data-tool-status={displayStatus}>
  <ControlHint content="进入子智能体聊天界面"><button type="button" className="tool-history-subagent-link" aria-label={`${subagentStatusAria} · ${row.label}`} onClick={event => {
    if (event.target instanceof Element && event.target.closest(".tool-row-data")) return;
    onOpenSubagent(directSubagentId);
  }}>
    {title}
    {raw.trigger && <span className="tool-row-data-slot">{raw.trigger}</span>}
  </button></ControlHint></div>
  {raw.content && <div className="tool-history-content tool-history-raw-content">{raw.content}</div>}</div>;
  }
  if (!shell && !expandableSubagent && !files.length) {
    return <div className="tool-history-entry"><div className={`agent-activity tool-history-row ${displayStatus}`} data-tool-status={displayStatus}>
  <div className="tool-history-static-summary">{title}{raw.trigger && <span className="tool-row-data-slot">{raw.trigger}</span>}</div></div>
  {raw.content && <div className="tool-history-content tool-history-raw-content">{raw.content}</div>}</div>;
  }
  return <div className="tool-history-entry"><details ref={details} open={open} onToggle={event => setOpen(event.currentTarget.open)} className={`agent-activity tool-history-row ${displayStatus}`} data-tool-status={displayStatus} data-edit-status={editOutcome}>
  <summary aria-label={`${editOutcome ? {
    completed: "已编辑",
    failed: "无法编辑",
    declined: "拒绝编辑",
  }[editOutcome] : displayStatus === "error" ? "失败" : displayStatus === "success" ? "成功" : "未完成"} · ${row.label}`} onClickCapture={event => {
    if (event.target instanceof Element && event.target.closest(".tool-row-data")) {
      disclosureBeforeClick.current = details.current?.open ?? false;
    }
  }}>
   {title}
   <ChevronRight size={14} aria-hidden="true" className="agent-activity-chevron"/>
   {raw.trigger && <span className="tool-row-data-slot">{raw.trigger}</span>}
  </summary>
  <ScrollArea
    className="tool-row-scroll-area"
    viewportRef={contentViewport}
    viewportClassName={`tool-history-content tool-row-content-viewport${files.length ? " tool-patch-content" : ""}`}
    onViewportScroll={edges.onScroll}
    viewportProps={{ "data-overflow-top": edges.top, "data-overflow-bottom": edges.bottom }}
  >
   {expandableSubagent && <ToolSubagentCard row={row}/>}
   {shell && (editOutcome === "failed" || editOutcome === "declined" ? <ToolEditFailure row={row}/> : <ToolContentCard title="Shell" copy={shellText} label="复制命令与输出" className="tool-shell-card"><pre className="tool-shell-content"><span aria-label="调用参数">$ {shell}</span>{row.result && <>{"\n\n"}<span aria-label="调用结果">{outputText}</span>{output?.exitCode !== undefined && <>{exitSeparator}<span className="tool-shell-exit-code">exit code: {output.exitCode}</span></>}</>}</pre></ToolContentCard>)}
   {files.map((file, index) => <ToolPatchDiff key={`${file.path}:${index}`} file={file}/>)}
  </ScrollArea>
 </details>{raw.content && <div className="tool-history-content tool-history-raw-content">{raw.content}</div>}</div>;
});
