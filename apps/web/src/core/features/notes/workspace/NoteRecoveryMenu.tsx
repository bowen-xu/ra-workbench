import { Fragment, useState } from "react";
import { Check, CircleAlert, Download, ExternalLink, FileJson, RotateCw } from "lucide-react";
import type { NoteReviewMenuAction } from "../editor/noteTextEditorPorts";
import { ControlHint } from "../../../components/ControlHint";
import { Button, UiDropdownMenu, UiDropdownMenuItem, UiDropdownMenuLabel, UiDropdownMenuSeparator } from "../../../ui";
import { getNotesGateway } from "../gateways";
import { collectNoteRecovery } from "../transfer/noteRecoveryExport";
import { saveNoteRecoveryFile } from "../transfer/saveNoteRecoveryFile";
import { notify } from "../../../services/notifications";

export function NoteRecoveryMenu({ pageId, label, status, message, actions = [] }: {
  readonly pageId: string;
  readonly label: string;
  readonly status: string;
  readonly message: string | undefined;
  readonly actions?: readonly NoteReviewMenuAction[];
}): React.JSX.Element {
  const [busy, setBusy] = useState(false);
  async function exportFile(kind: "recovery" | "diagnostics") {
    if (busy) return;
    setBusy(true);
    try {
      const data = await collectNoteRecovery(pageId, getNotesGateway(), { status, ...(message ? { message } : {}) }, kind === "recovery");
      const result = await saveNoteRecoveryFile(`note-${kind}-${new Date().toISOString().replace(/[:.]/g, "-")}.json`, kind === "recovery" ? data : data.diagnostics);
      if (result !== "cancelled") {
        notify.success(`${result === "saved" ? "已导出" : "已发起下载"}${kind === "recovery" ? "数据恢复包" : "错误日志"}${data.missing.length ? `（${data.missing.length} 项材料不可读取，详见文件内清单）` : ""}。`);
      }
    } catch (reason) {
      notify.error(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }
  return (
    <ControlHint content={label}>
      <span className="note-recovery-menu-host" role="status" aria-label={label}>
        <UiDropdownMenu
          label={label}
          menuLabel="笔记恢复与诊断"
          className="note-recovery-menu"
          triggerRender={<Button variant="ghost" size="icon-sm" type="button" />}
          triggerClassName={`note-save-state note-page-icon-button ${status}`}
          trigger={<CircleAlert aria-hidden="true" className="size-4" />}
          portal
          hint={false}
          showTitle={false}
          disabled={busy}
        >
          {actions.map((action, index) => {
            const Icon = { keep: Check, retry: RotateCw, open: ExternalLink }[action.icon];
            const showGroup = action.group && (index === 0 || actions[index - 1]?.group !== action.group);
            return (
              <Fragment key={action.id}>
                {showGroup && <UiDropdownMenuLabel>{action.group}</UiDropdownMenuLabel>}
                <UiDropdownMenuItem
                  disabled={busy || action.disabled}
                  icon={<Icon aria-hidden="true" size={16} />}
                  onClick={action.run}
                >
                  {action.label}
                </UiDropdownMenuItem>
              </Fragment>
            );
          })}
          {actions.length > 0 && <UiDropdownMenuSeparator />}
          <UiDropdownMenuItem disabled={busy} icon={<Download aria-hidden="true" size={16} />} onClick={() => void exportFile("recovery")}>
            导出数据恢复包
          </UiDropdownMenuItem>
          <UiDropdownMenuItem disabled={busy} icon={<FileJson aria-hidden="true" size={16} />} onClick={() => void exportFile("diagnostics")}>
            导出错误日志
          </UiDropdownMenuItem>
        </UiDropdownMenu>
      </span>
    </ControlHint>
  );
}
