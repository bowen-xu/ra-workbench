import { useEffect, useState } from "react";
import { ChevronRight, FileDown } from "lucide-react";
import { UiDropdownMenu, UiDropdownMenuItem } from "../../../ui";
import { getAppRuntime } from "../../../runtime/appRuntime";
import { invoke } from "../../../runtime/platformCore";
import { useNotesClient } from "../NotesClient";
import { startNoteDocumentExport } from "./noteDocumentExport";

export function NoteExportMenu({ pageId, title }: {
  readonly pageId: string;
  readonly title: string;
}): React.JSX.Element {
  const client = useNotesClient();
  const [pdfAvailable, setPdfAvailable] = useState(false);

  useEffect(() => {
    if (getAppRuntime().mode !== "desktop") return;
    let active = true;
    void invoke<{ pdf: boolean }>("note_document_export_capabilities").then(
      (result) => { if (active) setPdfAvailable(result.pdf); },
      () => { if (active) setPdfAvailable(false); },
    );
    return () => { active = false; };
  }, []);

  return (
    <UiDropdownMenu
      label="导出"
      className="note-export-menu w-full"
      showTitle={false}
      portal
      triggerRender={<button type="button" />}
      triggerClassName="flex w-full cursor-pointer items-center gap-2 rounded-xl border-0 bg-transparent px-2.5 py-1.5 text-left text-[length:var(--ui-font-label)] text-popover-foreground transition-colors outline-none hover:bg-accent hover:text-accent-foreground data-[active-item]:bg-accent data-[active-item]:text-accent-foreground"
      trigger={
        <>
          <span className="inline-flex size-4 shrink-0 items-center justify-center opacity-80" aria-hidden="true">
            <FileDown aria-hidden="true" size={16} />
          </span>
          <span className="min-w-0 flex-1 truncate">导出</span>
          <ChevronRight className="ml-auto size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        </>
      }
    >
      <UiDropdownMenuItem
        disabled={!pdfAvailable}
        aria-label={pdfAvailable ? "导出 PDF" : "导出 PDF（仅支持原生 PDF 的桌面应用可用）"}
        onClick={() => void startNoteDocumentExport("pdf", pageId, title, (id) => client.gateway.readNoteAsset(id))}
      >
        导出 PDF
      </UiDropdownMenuItem>
      <UiDropdownMenuItem
        onClick={() => void startNoteDocumentExport("html", pageId, title, (id) => client.gateway.readNoteAsset(id))}
      >
        导出 HTML
      </UiDropdownMenuItem>
    </UiDropdownMenu>
  );
}
