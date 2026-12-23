import { ControlHint } from "../ControlHint";
import { Button, ButtonGroup, ButtonGroupSeparator } from "../../ui";
import { Check, ChevronDown, ChevronUp, GitCompareArrows, X } from "lucide-react";
import "./EditorDiffControls.css";

/** Shared review controls. The host owns document, baseline, and history. */
export function EditorDiffControls({ count, active, disabled = false, showBulk = true, onMove, onResolve }: {
  readonly count: number;
  readonly active: number;
  readonly disabled?: boolean;
  readonly showBulk?: boolean;
  readonly onMove: (direction: "previous" | "next") => void;
  readonly onResolve: (action: "keep" | "undo", scope: "current" | "all") => void;
}): React.JSX.Element | null {
  if (!count) return null;
  return <div className="editor-diff-controls editor-diff-control-row" aria-label="变更控制" data-has-bulk={showBulk ? "true" : "false"}>
    <div className="editor-diff-control-group editor-diff-navigation-group" data-slot="button-group">
      <span className="editor-diff-control-counter">
        <span className="editor-diff-control-icon" aria-hidden="true"><GitCompareArrows size={14} /></span>
        <span aria-label="当前变更位置">{`${active}/${count}`}</span>
      </span>
      <span className="editor-diff-control-divider editor-diff-divider-nav" aria-hidden="true" />
      <ControlHint content="上一处变更" wrap>
        <Button aria-label="上一处变更" className="editor-diff-nav" disabled={disabled} onClick={() => onMove("previous")} size="icon-xs" type="button" variant="ghost">
          <ChevronUp aria-hidden="true" size={14} />
        </Button>
      </ControlHint>
      <ControlHint content="下一处变更" wrap>
        <Button aria-label="下一处变更" className="editor-diff-nav" disabled={disabled} onClick={() => onMove("next")} size="icon-xs" type="button" variant="ghost">
          <ChevronDown aria-hidden="true" size={14} />
        </Button>
      </ControlHint>
      <span className="editor-diff-control-divider editor-diff-divider-resolve" aria-hidden="true" />
      <ControlHint content="应用当前变更" wrap>
        <Button aria-label="应用当前变更" className="editor-diff-accept" disabled={disabled || !active} onClick={() => onResolve("keep", "current")} size="icon-xs" type="button" variant="ghost">
          <Check aria-hidden="true" size={14} />
        </Button>
      </ControlHint>
      <ControlHint content="撤销当前变更" wrap>
        <Button aria-label="撤销当前变更" className="editor-diff-reject" disabled={disabled || !active} onClick={() => onResolve("undo", "current")} size="icon-xs" type="button" variant="ghost">
          <X aria-hidden="true" size={14} />
        </Button>
      </ControlHint>
    </div>
    {showBulk && <ButtonGroup className="editor-diff-control-group editor-diff-bulk-group">
      <Button aria-label="Undo all" className="editor-diff-all editor-diff-all-undo" disabled={disabled} onClick={() => onResolve("undo", "all")} size="xs" type="button" variant="ghost">Undo all</Button>
      <ButtonGroupSeparator className="editor-diff-bulk-separator" />
      <Button aria-label="Keep all" className="editor-diff-all editor-diff-all-keep" disabled={disabled} onClick={() => onResolve("keep", "all")} size="xs" type="button" variant="ghost">Keep all</Button>
    </ButtonGroup>}
  </div>;
}
