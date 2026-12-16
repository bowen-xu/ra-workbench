import { Popover } from "../overlay/OverlayPopup";
import { usePopoverStore } from "@ariakit/react";
import { SelectionFloatingToolbar } from "@research-assistant/common-components/selection-toolbar";
import { useCallback, useMemo, useRef, useState, type RefObject } from "react";
import { Text } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import type { AgentEvidenceInput } from "@research-assistant/core/agent";
import { formatSourceLink, parseSourceLink, type SourceLineRange } from "@research-assistant/core/source";
import { SelectionAskAiButton, SelectionAskAiEditor } from "../../features/agent/SelectionAskAi";
import { submitEvidenceAnnotation, type SelectionAnnotationIntent } from "../../features/agent/submitEvidenceAnnotation";
import { useAgentCanvasMessage } from "../../features/agent/AgentCanvasShell";
import type { SourceNavigationLocation } from "../../features/agent/sourceNavigation";
import { notify } from "../../services/notifications";
import { rawLineRange } from "./textDocumentSourceMap";

export interface TextSelectionRange {
  readonly from: number;
  readonly to: number;
}

/** How a surface reports one selection in a document's raw text. */
export interface TextSelectionHost {
  /** Offsets of the current selection; null leaves nothing to annotate. */
  readonly selection: TextSelectionRange | null;
  /** Raw text between two offsets. */
  readonly slice: (from: number, to: number) => string;
  /** Rows and code-point columns of a raw range. */
  readonly lineRange: (from: number, to: number) => SourceLineRange;
  /** A locator for a raw range, read again while a popover is open; null when it is off screen. */
  readonly locate: (from: number, to: number) => () => DOMRect | null;
  /** Puts keyboard focus back on the surface. */
  readonly focus: () => void;
}

function selectionRect(view: EditorView | null, from: number, to: number): DOMRect | null {
  if (!view || !view.dom.isConnected) return null;
  try {
    const first = view.coordsAtPos(from);
    const last = view.coordsAtPos(to);
    if (!first || !last) return null;
    const left = Math.min(first.left, last.left);
    const top = Math.min(first.top, last.top);
    const right = Math.max(first.right, last.right);
    const bottom = Math.max(first.bottom, last.bottom);
    return new DOMRect(left, top, Math.max(1, right - left), Math.max(1, bottom - top));
  } catch {
    return null;
  }
}

function documentLabel(path: string): string {
  const name = path.split(/[\\/]/u).at(-1)?.trim();
  return name && name.length > 0 ? name : "文本选区";
}

/** Selection Ask-AI toolbar and annotation popover over a selection of one document's raw text. */
export function DocumentSelectionAskAi({ host, documentPath, documentSource }: {
  readonly host: TextSelectionHost;
  readonly documentPath: string;
  /** The document's `source://` address. Without it the evidence quotes the text only. */
  readonly documentSource?: string;
}): React.JSX.Element {
  const send = useAgentCanvasMessage();
  const panel = useRef<HTMLDivElement>(null);
  const [target, setTarget] = useState<{
    readonly evidence: readonly AgentEvidenceInput[];
    readonly location: SourceNavigationLocation;
  } | null>(null);
  const address = useMemo(() => {
    if (documentSource === undefined) return undefined;
    try { return parseSourceLink(documentSource); } catch { return undefined; }
  }, [documentSource]);

  const label = documentLabel(documentPath);
  const selection = host.selection;
  const triggerPopover = usePopoverStore({ open: target === null && selection !== null, placement: "top-start" });
  const editorPopover = usePopoverStore({ open: target !== null, placement: "bottom-start" });

  const open = useCallback(() => {
    if (!selection) return;
    const text = host.slice(selection.from, selection.to);
    if (!text.trim()) {
      notify.info("请先选择文本内容。");
      return;
    }
    const evidence: readonly AgentEvidenceInput[] = [{
      type: "annotation",
      comment: "",
      title: label,
      text,
      ...(address ? {source: formatSourceLink({path: address.path, locator: {kind: "line", range: host.lineRange(selection.from, selection.to)}})} : {}),
    }];
    setTarget({
      evidence,
      location: {
        getAnchorRect: host.locate(selection.from, selection.to),
      },
    });
  }, [address, host, label, selection]);

  const close = useCallback(() => {
    const restoreFocus = panel.current?.contains(document.activeElement);
    setTarget(null);
    if (restoreFocus) host.focus();
  }, [host]);

  async function submit(comment: string, intent?: SelectionAnnotationIntent): Promise<void> {
    if (!target) return;
    await submitEvidenceAnnotation({
      capture: async () => target.evidence,
      resources: undefined,
      comment,
      ...(intent ? { intent } : {}),
      submit: send,
      discard: close,
    });
  }

  return <>
    {target === null && selection !== null && (
      <Popover
        store={triggerPopover}
        portal
        fixed
        modal={false}
        gutter={6}
        fitViewport
        getAnchorRect={() => host.locate(selection.from, selection.to)()}
        hideOnEscape={false}
        hideOnInteractOutside={false}
        autoFocusOnShow={false}
        autoFocusOnHide={false}
        className="text-selection-ask-ai-popover"
      >
        <SelectionFloatingToolbar ariaLabel="文本选区操作">
          <SelectionAskAiButton
            className="workbench-selection-toolbar__btn text-selection-ask-ai-button"
            onMouseDown={event => event.preventDefault()}
            onClick={open}
          />
        </SelectionFloatingToolbar>
      </Popover>
    )}
    {target !== null && (
      <Popover
        ref={panel}
        store={editorPopover}
        portal
        fixed
        modal={false}
        gutter={8}
        fitViewport
        getAnchorRect={() => target.location.getAnchorRect()}
        hideOnEscape={false}
        hideOnInteractOutside={false}
        autoFocusOnHide={false}
        className="annotation-comment-popover"
        aria-label="问AI：文本选区"
      >
        <SelectionAskAiEditor title={label} onCancel={close} onSubmit={submit} />
      </Popover>
    )}
  </>;
}

/** The CodeMirror surface of a generic TextEditor document. */
export function TextSelectionAskAi({ editorRef, documentPath, documentSource, selection }: {
  readonly editorRef: RefObject<EditorView | null>;
  readonly documentPath: string;
  /** The document's `source://` address. Without it the evidence quotes the text only. */
  readonly documentSource?: string;
  readonly selection: TextSelectionRange | null;
}): React.JSX.Element {
  const host = useMemo<TextSelectionHost>(() => ({
    selection,
    slice: (from, to) => editorRef.current?.state.sliceDoc(from, to) ?? "",
    lineRange: (from, to) => rawLineRange(editorRef.current?.state.doc ?? Text.empty, from, to),
    locate: (from, to) => () => selectionRect(editorRef.current, from, to),
    focus: () => editorRef.current?.focus(),
  }), [editorRef, selection]);
  return <DocumentSelectionAskAi host={host} documentPath={documentPath} {...(documentSource !== undefined ? {documentSource} : {})} />;
}
