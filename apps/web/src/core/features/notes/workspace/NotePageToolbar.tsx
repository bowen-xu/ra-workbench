import type { ReactNode, Ref } from "react";
import { MoreHorizontal, Search, SlidersHorizontal } from "lucide-react";
import { WorkspaceHeader } from "@research-assistant/common-components/header";
import { requestActiveBlockEditorSearch } from "../../../components/block-editor/blockEditorSearch";
import { ControlHint } from "../../../components/ControlHint";
import { Button, UiDropdownMenu } from "../../../ui";
import type { NoteSaveStatus } from "../editor/noteSaveController";
import { NoteSaveRecoveryActions } from "./NoteSaveRecoveryActions";
import { NoteSaveState } from "./NoteSaveState";
import "./NotePageToolbar.css";
import { useTextEditorHeld } from "../editor/noteTextEditorPorts";

interface Props {
  readonly variant?: "bar" | "toolbar";
  readonly borderless?: boolean;
  readonly className?: string;
  readonly leading?: ReactNode;
  readonly center?: ReactNode;
  readonly lifecycleActions?: ReactNode;
  readonly pageId?: string;
  readonly disabled?: boolean;
  readonly onRetrySave?: () => void;
  readonly saveStatus: NoteSaveStatus;
  readonly saveMessage: string | undefined;
  readonly favorite: boolean;
  readonly canFavorite?: boolean;
  readonly onFavoriteChange: (favorite: boolean) => void;
  /** Optional file-details surface for writing files; ordinary Note Pages have no properties panel. */
  readonly propertiesId?: string;
  readonly showProperties?: boolean;
  readonly onToggleProperties?: () => void;
  readonly onOpenSearch?: () => void;
  readonly moreButtonRef?: Ref<HTMLButtonElement>;
  readonly children: ReactNode;
}

export function NotePageToolbar(props: Props): React.JSX.Element {
  const held = useTextEditorHeld(props.pageId ?? "");
  const writing = held || !!props.disabled || props.saveStatus === "conflict";
  const favoriteLabel = props.favorite ? "取消收藏" : "收藏页面";
  const variant = props.variant ?? "toolbar";
  const className = variant === "toolbar"
    ? ["note-page-toolbar", props.className].filter(Boolean).join(" ")
    : props.className;

  return <WorkspaceHeader
    variant={variant}
    borderless={props.borderless}
    className={className}
    leading={props.leading}
    center={props.center}
    actionsLabel="笔记页面操作"
    leadingActions={(props.lifecycleActions || props.onRetrySave) ? <>
      {props.lifecycleActions}
      {props.onRetrySave && <NoteSaveRecoveryActions saveStatus={props.saveStatus} saveMessage={props.saveMessage} onRetrySave={props.onRetrySave} />}
    </> : undefined}
    saveIndicator={<NoteSaveState status={props.saveStatus} message={props.saveMessage} {...(props.pageId ? { pageId: props.pageId } : {})} />}
    extraActions={(props.onOpenSearch !== undefined || props.onToggleProperties === undefined)
      ? <ControlHint content="在笔记中查找（Cmd/Ctrl+F）"><Button aria-label="在笔记中查找" variant="ghost" size="icon-sm" className="workbench-workspace-header__icon-btn note-page-icon-button" onClick={event => { if (props.onOpenSearch) props.onOpenSearch(); else requestActiveBlockEditorSearch(event.currentTarget); }} type="button"><Search aria-hidden="true" className="size-4" /></Button></ControlHint>
      : undefined}
    favorite={props.favorite}
    canFavorite={props.canFavorite !== false}
    favoriteDisabled={writing}
    favoriteLabel={favoriteLabel}
    onFavoriteToggle={() => props.onFavoriteChange(!props.favorite)}
    trailingActions={props.onToggleProperties
      ? <ControlHint content="页面属性"><Button aria-label="页面属性" aria-controls={props.propertiesId} aria-expanded={props.showProperties} variant="ghost" size="icon-sm" className="workbench-workspace-header__icon-btn note-page-icon-button" onClick={props.onToggleProperties} type="button"><SlidersHorizontal aria-hidden="true" className="size-4" /></Button></ControlHint>
      : undefined}
    moreMenu={<UiDropdownMenu hint portal className="note-page-menu" label="更多页面操作" trigger={<MoreHorizontal aria-hidden="true" className="size-4" />} triggerRender={<Button variant="ghost" size="icon-sm" type="button" />} triggerClassName="workbench-workspace-header__icon-btn note-page-icon-button" {...(props.moreButtonRef === undefined ? {} : { triggerRef: props.moreButtonRef })}>{props.children}</UiDropdownMenu>}
    hint={ControlHint}
  />;
}
