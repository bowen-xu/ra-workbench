import type { Components } from "react-markdown";
import { toJsxRuntime } from "hast-util-to-jsx-runtime";
import { jsx, jsxs, Fragment } from "react/jsx-runtime";
import { Text } from "@codemirror/state";
import { memo, startTransition, useCallback, useEffect, useMemo, useRef, useState } from "react";
import "katex/dist/katex.min.css";
import type { SourceLineRange } from "@research-assistant/core/source";
import { useMarkdownRenderQueue } from "../../features/agent/markdown/MarkdownRenderScope";
import type { MarkdownSnapshot } from "../../features/agent/markdown/MarkdownRenderQueue";
import type { MarkdownBlock } from "../../features/agent/markdown/markdownProtocol";
import { openSourceLink } from "../../features/agent/sourceNavigation";
import type { SourceNavigationLocation } from "../../contracts/sourceNavigation";
import { notify } from "../../services/notifications";
import { Skeleton } from "../../ui";
import { DocumentSelectionAskAi, type TextSelectionHost } from "./TextSelectionAskAi";
import { blockSourceBounds, generatedRoom, lineRangeOffsets, rawLineRange, rawSelection, renderedRange, withSourcePositions, type RawTextRange, type SourceRoom } from "./textDocumentSourceMap";
import "./TextDocumentPreview.css";

const components: Components & { "agent-math": NonNullable<Components["span"]> } = {
  // The chat pipeline wraps each finished formula; the preview only needs its own scroll box.
  "agent-math": ({ children, node, ...props }) => <span {...props} className="text-document-preview-math" data-math-display={node?.properties["data-math-display"] === true ? "" : undefined}>{children}</span>,
  a: ({ children, href, node: _node, ...props }) => {
    // A destination the shared sanitizer removed stays an inert link.
    if (!href) return <a {...props}>{children}</a>;
    if (href.startsWith("source://")) return <a {...props} href={href} onClick={event => { event.preventDefault(); openSourceLink(href); }}>{children}</a>;
    return <a {...props} href={href} rel="noreferrer" target="_blank">{children}</a>;
  },
};

/** A request to show a range of the raw text, answered as the source view answers it. */
export interface PreviewFocusRequest {
  /** Identity of one navigation request; each is answered once, by whichever view shows the text. */
  readonly token: unknown;
  readonly range?: SourceLineRange;
  readonly onLocated?: (location?: SourceNavigationLocation) => void;
  readonly onError?: (reason: unknown) => void;
  /** Says whether a view has already answered this request. The caller keeps passing a request on after it is answered. */
  readonly isAnswered?: () => boolean;
  /** Says that this view has taken the request, so that no other view answers it as well. */
  readonly onAnswered?: () => void;
}

/** Brings rendered text into view the way the source view brings its selection into view: it scrolls only as
 * far as is needed, in the document and in a wide code block, table or formula that holds the text.
 * `rect` is where the text begins; `towards` is the part of it that is reached sideways. */
function reveal(root: HTMLElement, target: Element, rect: DOMRect, towards: DOMRect): void {
  const top = root.getBoundingClientRect().top + root.clientTop;
  if (rect.top < top + 24) root.scrollTop += rect.top - top - 24;
  else if (rect.bottom > top + root.clientHeight - 24) root.scrollTop += rect.bottom - top - root.clientHeight + 24;
  for (let box = target; box !== root && box.parentElement; box = box.parentElement) {
    // Only a box wider than the room it has, such as a table or a formula, scrolls sideways.
    if (box.scrollWidth <= box.clientWidth) continue;
    const frame = box.getBoundingClientRect();
    if (towards.left < frame.left + 8) box.scrollLeft += towards.left - frame.left - 8;
    else if (towards.right > frame.right - 8) box.scrollLeft += towards.right - frame.right + 8;
  }
}

/** The part of a selected range that is reached sideways. A selection that names its own characters is shown
 * from its start. One that stands for a longer source, such as a whole displayed formula, is shown at the part
 * that lies as far along it as the cited text lies along its source. */
function towards(range: Range, rects: DOMRectList, from: number): DOMRect {
  const room = generatedRoom(range.startContainer);
  const share = room && room.to > room.from ? (from - room.from) / (room.to - room.from) : 0;
  return rects[Math.min(rects.length - 1, Math.floor(rects.length * Math.max(0, Math.min(1, share))))]!;
}

/** Selects the rendered text of a raw range, brings it into view and reports where it is.
 * The report follows that text as long as it stays on screen, so a popover anchored to it stays put. */
function locateRange(root: HTMLElement, from: number, to: number): SourceNavigationLocation | undefined {
  const range = renderedRange(root, from, to);
  // Text that could not be rendered is shown as it is; it still has a place.
  const plain = range ? null : root.querySelector(".text-document-preview-raw");
  if (!range && !plain) return undefined;
  const selection = range ? document.getSelection() : null;
  if (range && selection) { selection.removeAllRanges(); selection.addRange(range); }
  const rects = range?.getClientRects();
  const start = range?.startContainer;
  const holder = start === undefined ? undefined : start.nodeType === Node.TEXT_NODE ? start.parentElement : start as Element;
  if (range && rects && rects.length > 0 && holder && rects[0]!.height > 0) reveal(root, holder, rects[0]!, towards(range, rects, from));
  else if (plain) reveal(root, plain, plain.getBoundingClientRect(), plain.getBoundingClientRect());
  // Keyboard focus follows the selection, as it does in the source view.
  root.focus({ preventScroll: true });
  return { getAnchorRect: () => {
    if (range && range.startContainer.isConnected && range.endContainer.isConnected) {
      const rects = range.getClientRects(), frame = root.getBoundingClientRect();
      const rect = within(rects, frame, false) ?? within(rects, frame, true) ?? rects[0] ?? range.getBoundingClientRect();
      return new DOMRect(rect.left, rect.top, Math.max(1, rect.width), Math.max(1, rect.height));
    }
    return plain?.isConnected ? plain.getBoundingClientRect() : null;
  } };
}

/** The first rectangle of a selected range that lies inside a frame; with `touching`, one that merely reaches
 * into it. A range wider than the box it scrolls in begins outside that box once the cited part is reached,
 * and what is scrolled out of the document is not on screen either. */
function within(rects: DOMRectList, frame: DOMRect, touching: boolean): DOMRect | undefined {
  for (let index = 0; index < rects.length; index++) {
    const rect = rects[index]!;
    const inside = touching ? rect.right > frame.left && rect.left < frame.right && rect.bottom > frame.top && rect.top < frame.bottom
      : rect.left >= frame.left && rect.right <= frame.right && rect.top >= frame.top && rect.bottom <= frame.bottom;
    if (rect.width > 0 && rect.height > 0 && inside) return rect;
  }
  return undefined;
}

/** Read-only rendering of a text document. It shares the chat's grammar, sanitizer and worker.
 * Its text stays selectable, and a selection cites the matching range of the raw text.
 * A cited range is shown in this text as it is; it never gives way to the source view. */
export function TextDocumentPreview({ value, label, documentSource, active, focusRequest }: {
  readonly value: string;
  readonly label: string;
  /** The document's `source://` address. Without it a selection is quoted without a link. */
  readonly documentSource?: string;
  /** False while another document is shown; a cited range waits until this text is visible. */
  readonly active?: boolean;
  readonly focusRequest?: PreviewFocusRequest;
}): React.JSX.Element {
  const element = useRef<HTMLDivElement>(null);
  const queue = useMarkdownRenderQueue();
  const [snapshot, setSnapshot] = useState<MarkdownSnapshot | null>(null);
  const [selection, setSelection] = useState<RawTextRange | null>(null);
  const connection = useRef<ReturnType<typeof queue.connect> | null>(null);
  const handled = useRef<unknown>(undefined);
  const text = useRef(value); text.current = value;
  useEffect(() => {
    let alive = true, reported = false;
    const client = queue.connect(next => {
      if (!alive) return;
      if (next.failed && !reported) {
        reported = true;
        notify.error("AGENT_MARKDOWN_RENDER_FAILED：文档预览排版失败，已显示原始文本。");
      }
      // Worker completion is output-only, interruptible React work.
      startTransition(() => setSnapshot(next));
    });
    connection.current = client; client.update({ value, reveal: false, streaming: false });
    return () => { alive = false; connection.current = null; client.dispose(); };
  }, [queue]);
  useEffect(() => {
    connection.current?.update({ value, reveal: false, streaming: false });
    // Offsets belong to one text, so a selection made in the previous one is not carried over.
    setSelection(null);
  }, [value]);
  useEffect(() => {
    const root = element.current;
    if (!root) return;
    const refresh = () => setSelection(rawSelection(root, document.getSelection(), text.current));
    document.addEventListener("selectionchange", refresh);
    return () => document.removeEventListener("selectionchange", refresh);
  }, []);
  // The text on screen is the one the request is about only once the worker has rendered the current value.
  const rendered = snapshot !== null && snapshot.value === value;
  useEffect(() => {
    const request = focusRequest;
    if (!active || !request || !rendered || handled.current === request.token || request.isAnswered?.()) return;
    handled.current = request.token;
    request.onAnswered?.();
    const root = element.current;
    if (!root) return;
    try {
      const doc = Text.of(value.split("\n"));
      const offsets = request.range ? lineRangeOffsets(doc, request.range) : { from: doc.line(1).from, to: doc.line(1).from };
      request.onLocated?.(locateRange(root, offsets.from, offsets.to));
    } catch (reason) { request.onError?.(reason); }
  }, [active, focusRequest, rendered, value]);
  const locate = useCallback<TextSelectionHost["locate"]>(() => {
    // The page keeps one selection, which moves elsewhere once a popover takes focus; this one keeps its own end points.
    const live = document.getSelection();
    const range = live && live.rangeCount > 0 ? live.getRangeAt(0).cloneRange() : null;
    return () => {
      if (!range || !range.startContainer.isConnected || !range.endContainer.isConnected) return null;
      const rect = range.getBoundingClientRect();
      return rect.width === 0 && rect.height === 0 ? null : rect;
    };
  }, []);
  // A block the pipeline generated without a position, such as displayed mathematics, takes the room between its neighbours.
  const rooms = useMemo(() => blockSourceBounds(snapshot?.blocks.map(block => block.tree) ?? [], value), [snapshot, value]);
  const host = useMemo<TextSelectionHost>(() => ({
    selection, locate,
    slice: (from, to) => value.slice(from, to),
    lineRange: (from, to) => rawLineRange(Text.of(value.split("\n")), from, to),
    focus: () => element.current?.focus(),
  }), [locate, selection, value]);
  // The application cancels any selection that begins outside its text-selection policy; this mark opts the document in.
  return <div className="text-document-preview" ref={element} role="document" aria-label={`预览 ${label}`} tabIndex={0} data-selectable-text>
    <div className="text-document-preview-body">
      {snapshot?.failed
        ? <pre className="text-document-preview-raw">{snapshot.value}</pre>
        : snapshot === null && value.trim().length > 0
          ? (
            <div className="flex flex-col gap-4 py-1" role="status" aria-busy="true">
              <span className="sr-only">正在排版文档预览…</span>
              <Skeleton aria-hidden="true" className="h-6 w-2/5 rounded-md" />
              <div aria-hidden="true" className="flex flex-col gap-2">
                <Skeleton aria-hidden="true" className="h-3.5 w-full rounded-md" />
                <Skeleton aria-hidden="true" className="h-3.5 w-11/12 rounded-md" />
                <Skeleton aria-hidden="true" className="h-3.5 w-4/5 rounded-md" />
              </div>
              <div aria-hidden="true" className="flex flex-col gap-2">
                <Skeleton aria-hidden="true" className="h-3.5 w-full rounded-md" />
                <Skeleton aria-hidden="true" className="h-3.5 w-5/6 rounded-md" />
                <Skeleton aria-hidden="true" className="h-3.5 w-2/3 rounded-md" />
              </div>
            </div>
          )
          : snapshot?.blocks.map((block, index) => <PreviewBlock key={index} block={block} raw={value} {...(rooms[index] ? { room: rooms[index] } : {})} />)}
    </div>
    <DocumentSelectionAskAi host={host} documentPath={label} {...(documentSource !== undefined ? {documentSource} : {})} />
  </div>;
}

/** A block whose source did not change keeps its tree, so it skips preparation, conversion and reconciliation. */
const PreviewBlock = memo(function PreviewBlock({ block, room, raw }: { readonly block: MarkdownBlock; readonly room?: SourceRoom; readonly raw: string }): React.JSX.Element {
  // The line break between two blocks is not content of either; every other block names its raw source.
  const tree = useMemo(() => block.tree.type === "text" && block.tree.value.trim() === "" ? block.tree : withSourcePositions(block.tree, room, raw), [block.tree, raw, room]);
  return toJsxRuntime({ type: "root", children: [tree] }, {
    Fragment, jsx, jsxs, components, passKeys: true, passNode: true, ignoreInvalidStyle: true,
  });
});
