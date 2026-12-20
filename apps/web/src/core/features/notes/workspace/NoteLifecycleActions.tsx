import type { NotePage } from "@research-assistant/core/notes";
import { ArchiveRestore, Trash2 } from "lucide-react";
import { ControlHint } from "../../../components/ControlHint";
import { Button } from "../../../ui";
import { useTextEditorHeld } from "../editor/noteTextEditorPorts";

interface Props {
  readonly page: NotePage;
  readonly disabled?: boolean;
  readonly onRestore?: (() => void) | undefined;
  readonly onPermanentlyDelete?: (() => void) | undefined;
}

/** Lifecycle actions remain available while the document itself is read-only. */
export function NoteLifecycleActions({ page, disabled, onRestore, onPermanentlyDelete }: Props): React.JSX.Element | null {
  const held = useTextEditorHeld(page.id);
  if (page.status === "active") return null;
  return <>
    {onRestore && (
      <ControlHint wrap content="恢复笔记">
        <Button aria-label="恢复笔记" variant="ghost" size="icon-sm" className="note-page-icon-button" disabled={disabled || held} onClick={onRestore} type="button">
          <ArchiveRestore aria-hidden="true" className="size-4" />
        </Button>
      </ControlHint>
    )}
    {page.status === "trashed" && onPermanentlyDelete && (
      <ControlHint wrap content="永久删除">
        <Button aria-label="永久删除" variant="ghost" size="icon-sm" className="note-page-icon-button note-lifecycle-delete" disabled={disabled || held} onClick={onPermanentlyDelete} type="button">
          <Trash2 aria-hidden="true" className="size-4" />
        </Button>
      </ControlHint>
    )}
  </>;
}
