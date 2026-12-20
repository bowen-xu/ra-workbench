import type { ReactNode } from "react";
import { History, MoreHorizontal, Search, Trash2 } from "lucide-react";
import { isDependentReadingNote, type ReadingNoteBlock } from "@research-assistant/core/notes";
import { WorkspaceHeader } from "@research-assistant/common-components/header";
import { ControlHint } from "../../../components/ControlHint";
import { requestActiveBlockEditorSearch } from "../../../components/block-editor/blockEditorSearch";
import { HbsNoteOperationLogMenu } from "../../../components/hbs/HbsNoteOperationLogMenu";
import { Button, UiDropdownMenu, UiDropdownMenuItem } from "../../../ui";
import { NoteSaveRecoveryActions, type NoteSaveRecoveryActionsProps } from "../workspace/NoteSaveRecoveryActions";
import { NoteSaveState } from "../workspace/NoteSaveState";
import { useTextEditorHeld } from "../editor/noteTextEditorPorts";
import { ReadingNoteSourceSection } from "./ReadingNoteSourceSection";
import { NoteExportMenu } from "../transfer/NoteExportMenu";

interface ReadingNoteDocumentHeaderProps extends NoteSaveRecoveryActionsProps {
  readonly lifecycleActions?: ReactNode;
  readonly pageId?: string;
  readonly exportTitle?: string;
  readonly readOnly?: boolean;
  readonly onDiffControlsTarget?: (element: HTMLDivElement | null) => void;
  readonly note?: ReadingNoteBlock;
  readonly contextTitle?: string;
  readonly onColorChange?: (color: string) => void;
  readonly onFavoriteChange?: (favorite: boolean) => void;
  readonly favorite?: boolean;
  readonly saveMessage: string | undefined;
  readonly onOpenHistory: () => void;
  readonly onOpenSearch?: () => void;
  readonly onTrash: () => void;
}

export function ReadingNoteDocumentHeader(props: ReadingNoteDocumentHeaderProps): React.JSX.Element {
  const held = useTextEditorHeld(props.pageId ?? props.note?.pageId ?? "");
  const favorite = props.favorite ?? props.note?.isFavorite ?? false;
  const menuLabel = props.note ? "阅读笔记操作" : "笔记操作";
  return (
    <>
      <WorkspaceHeader
        borderless
        className="note-page-topline reading-note-document-topline"
        actionsLabel="笔记页面操作"
        center={<div className="note-page-diff-controls" ref={props.onDiffControlsTarget} />}
        leadingActions={
          <>
            {props.lifecycleActions}
            <NoteSaveRecoveryActions {...props} />
          </>
        }
        saveIndicator={
          <NoteSaveState
            status={props.saveStatus}
            message={props.saveMessage}
            {...(props.pageId ? { pageId: props.pageId } : props.note?.pageId ? { pageId: props.note.pageId } : {})}
          />
        }
        extraActions={
          <ControlHint content="在笔记中查找（Cmd/Ctrl+F）">
            <Button
              variant="ghost"
              size="icon-sm"
              className="workbench-workspace-header__icon-btn note-page-icon-button"
              aria-label="在笔记中查找"
              onClick={(event) => {
                if (props.onOpenSearch) props.onOpenSearch();
                else requestActiveBlockEditorSearch(event.currentTarget);
              }}
              type="button"
            >
              <Search aria-hidden="true" className="size-4" />
            </Button>
          </ControlHint>
        }
        canFavorite={(!props.note || !isDependentReadingNote(props.note)) && !!props.onFavoriteChange}
        favorite={favorite}
        favoriteDisabled={held || !!props.readOnly || props.saveStatus === "conflict"}
        favoriteLabel={favorite ? "取消收藏" : "收藏笔记"}
        onFavoriteToggle={props.onFavoriteChange ? () => props.onFavoriteChange?.(!favorite) : undefined}
        moreMenu={
          <UiDropdownMenu
            hint
            portal
            className="note-page-menu"
            label={menuLabel}
            trigger={<MoreHorizontal aria-hidden="true" className="size-4" />}
            triggerRender={<Button variant="ghost" size="icon-sm" type="button" />}
            triggerClassName="workbench-workspace-header__icon-btn note-page-icon-button"
          >
            <UiDropdownMenuItem icon={<History aria-hidden="true" size={16} />} onClick={props.onOpenHistory}>
              版本历史
            </UiDropdownMenuItem>
            {(props.pageId ?? props.note?.pageId) && (
              <NoteExportMenu
                pageId={(props.pageId ?? props.note?.pageId)!}
                title={props.exportTitle ?? props.contextTitle ?? "阅读笔记"}
              />
            )}
            <HbsNoteOperationLogMenu pageId={props.pageId ?? props.note?.pageId} />
            <UiDropdownMenuItem
              destructive
              disabled={held || props.readOnly || props.saveStatus === "conflict"}
              icon={<Trash2 aria-hidden="true" size={16} />}
              onClick={props.onTrash}
            >
              移到回收站
            </UiDropdownMenuItem>
          </UiDropdownMenu>
        }
        hint={ControlHint}
      />
      <header className="reading-note-document-header">
        <div className="reading-note-document-tools">
          {props.note ? (
            <ReadingNoteSourceSection
              note={props.note}
              {...(props.onColorChange === undefined ? {} : { onColorChange: props.onColorChange })}
            />
          ) : (
            <p className="reading-note-source-title">{props.contextTitle}</p>
          )}
        </div>
      </header>
    </>
  );
}
