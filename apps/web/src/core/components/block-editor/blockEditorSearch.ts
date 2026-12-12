import { createExtension } from "@blocknote/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, TextSelection, type EditorState } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { isEditorSurfaceActive } from "./editorSurface";

export interface BlockEditorSearchQuery {
  readonly query: string;
  readonly caseSensitive: boolean;
  readonly wholeWord: boolean;
}

export interface BlockEditorSearchMatch {
  readonly from: number;
  readonly to: number;
}

export interface BlockEditorSearchState {
  readonly open: boolean;
  readonly query: BlockEditorSearchQuery;
  readonly matches: readonly BlockEditorSearchMatch[];
  readonly activeIndex: number;
  readonly decorations: DecorationSet;
}

export type BlockEditorSearchAction =
  | { readonly type: "open"; readonly query?: Partial<BlockEditorSearchQuery> }
  | { readonly type: "update"; readonly query: Partial<BlockEditorSearchQuery> }
  | { readonly type: "navigate"; readonly delta: 1 | -1 }
  | { readonly type: "afterReplace"; readonly nextFrom: number }
  | { readonly type: "close" };

export const BLOCK_EDITOR_SEARCH_EXTENSION_KEY = "block-editor-search";

export const blockEditorSearchPluginKey = new PluginKey<BlockEditorSearchState>(
  BLOCK_EDITOR_SEARCH_EXTENSION_KEY,
);

export const DEFAULT_BLOCK_EDITOR_SEARCH_QUERY: BlockEditorSearchQuery = {
  query: "",
  caseSensitive: false,
  wholeWord: false,
};

const WORD_CHAR = /[\p{L}\p{N}_]/u;
const MAX_PREFILL_LENGTH = 200;

interface TextRun {
  readonly text: string;
  readonly startPos: number;
  readonly offsetInSegment: number;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function firstCodePoint(value: string): string {
  const code = value.codePointAt(0);
  return code === undefined ? "" : String.fromCodePoint(code);
}

function lastCodePoint(value: string): string {
  const chars = Array.from(value);
  return chars[chars.length - 1] ?? "";
}

function hasWholeWordBoundary(segment: string, start: number, end: number, matchedText: string): boolean {
  const first = firstCodePoint(matchedText);
  const last = lastCodePoint(matchedText);
  if (first && WORD_CHAR.test(first) && start > 0) {
    const before = lastCodePoint(segment.slice(Math.max(0, start - 2), start));
    if (before && WORD_CHAR.test(before)) return false;
  }
  if (last && WORD_CHAR.test(last) && end < segment.length) {
    const after = firstCodePoint(segment.slice(end, Math.min(segment.length, end + 2)));
    if (after && WORD_CHAR.test(after)) return false;
  }
  return true;
}

function mapSegmentOffset(runs: readonly TextRun[], offset: number, side: "start" | "end"): number {
  for (const run of runs) {
    const runStart = run.offsetInSegment;
    const runEnd = runStart + run.text.length;
    if (side === "start" ? offset >= runStart && offset < runEnd : offset > runStart && offset <= runEnd) {
      return run.startPos + (offset - runStart);
    }
  }
  const fallback = runs[runs.length - 1];
  return fallback ? fallback.startPos + fallback.text.length : 0;
}

function collectSegmentMatches(
  segment: string,
  runs: readonly TextRun[],
  query: BlockEditorSearchQuery,
  matches: BlockEditorSearchMatch[],
): void {
  if (!segment || !query.query) return;
  const pattern = new RegExp(escapeRegExp(query.query), query.caseSensitive ? "gu" : "giu");
  for (const match of segment.matchAll(pattern)) {
    const matchedText = match[0];
    if (!matchedText) continue;
    const start = match.index;
    const end = start + matchedText.length;
    if (query.wholeWord && !hasWholeWordBoundary(segment, start, end, matchedText)) continue;
    matches.push({
      from: mapSegmentOffset(runs, start, "start"),
      to: mapSegmentOffset(runs, end, "end"),
    });
  }
}

/** Traverse ProseMirror textblocks without mutating document state or HBS history.
 * Adjacent text nodes with different inline marks are joined within each textblock
 * while inline atom boundaries (e.g. equations, hard breaks) separate segments. */
export function findDocumentMatches(
  doc: ProseMirrorNode,
  query: BlockEditorSearchQuery,
): readonly BlockEditorSearchMatch[] {
  if (!query.query) return [];
  const matches: BlockEditorSearchMatch[] = [];
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    let segment = "";
    let runs: TextRun[] = [];
    const flush = () => {
      if (segment.length > 0) {
        collectSegmentMatches(segment, runs, query, matches);
        segment = "";
        runs = [];
      }
    };
    node.forEach((child, offset) => {
      if (child.isText && child.text) {
        runs.push({ text: child.text, startPos: pos + 1 + offset, offsetInSegment: segment.length });
        segment += child.text;
      } else {
        flush();
      }
    });
    flush();
    return false;
  });
  return matches;
}

export function buildSearchDecorations(
  doc: ProseMirrorNode,
  matches: readonly BlockEditorSearchMatch[],
  activeIndex: number,
): DecorationSet {
  if (matches.length === 0) return DecorationSet.empty;
  const decorations = matches.map((match, index) => Decoration.inline(match.from, match.to, {
    class: index === activeIndex
      ? "block-editor-search-match block-editor-search-match-active"
      : "block-editor-search-match",
    "data-search-match-index": String(index),
  }));
  return DecorationSet.create(doc, decorations);
}

function pickNearestMatchIndex(
  matches: readonly BlockEditorSearchMatch[],
  anchorPos: number,
  fallbackToEnd = false,
): number {
  if (matches.length === 0) return -1;
  const index = matches.findIndex(match => match.to >= anchorPos);
  if (index >= 0) return index;
  return fallbackToEnd ? matches.length - 1 : 0;
}

function pickNextMatchAfter(
  matches: readonly BlockEditorSearchMatch[],
  pos: number,
): number {
  if (matches.length === 0) return -1;
  const index = matches.findIndex(match => match.from >= pos);
  return index >= 0 ? index : 0;
}

function emptySearchState(query: BlockEditorSearchQuery = DEFAULT_BLOCK_EDITOR_SEARCH_QUERY): BlockEditorSearchState {
  return {
    open: false,
    query,
    matches: [],
    activeIndex: -1,
    decorations: DecorationSet.empty,
  };
}

export function getBlockEditorSearchState(state: EditorState): BlockEditorSearchState {
  return blockEditorSearchPluginKey.getState(state) ?? emptySearchState();
}

export function dispatchBlockEditorSearch(view: EditorView, action: BlockEditorSearchAction): void {
  view.dispatch(view.state.tr.setMeta(blockEditorSearchPluginKey, action).setMeta("addToHistory", false));
}

function getReplacementMarks(doc: ProseMirrorNode, from: number, to: number) {
  const samplePos = from < to ? from + 1 : from;
  return doc.resolve(Math.min(samplePos, doc.content.size)).marks();
}

/** Replace the active match via a normal ProseMirror transaction (undoable, triggers HBS onChange),
 * preserving inline marks (e.g. bold, italic, link) at the match start. */
export function replaceActiveSearchMatch(view: EditorView, replacement: string): boolean {
  if (!view.editable) return false;
  const searchState = getBlockEditorSearchState(view.state);
  if (!searchState.open || !searchState.query.query || searchState.activeIndex < 0) return false;
  const activeMatch = searchState.matches[searchState.activeIndex];
  if (!activeMatch) return false;
  const { tr, doc, schema } = view.state;
  if (replacement.length > 0) {
    const marks = getReplacementMarks(doc, activeMatch.from, activeMatch.to);
    tr.replaceWith(activeMatch.from, activeMatch.to, schema.text(replacement, marks));
  } else {
    tr.delete(activeMatch.from, activeMatch.to);
  }
  tr.setMeta(blockEditorSearchPluginKey, {
    type: "afterReplace",
    nextFrom: activeMatch.from + replacement.length,
  } satisfies BlockEditorSearchAction);
  view.dispatch(tr);
  return true;
}

/** Replace all matches in a single reverse-order ProseMirror transaction so one undo restores all. */
export function replaceAllSearchMatches(view: EditorView, replacement: string): number {
  if (!view.editable) return 0;
  const searchState = getBlockEditorSearchState(view.state);
  if (!searchState.open || !searchState.query.query || searchState.matches.length === 0) return 0;
  const { tr, schema } = view.state;
  for (let index = searchState.matches.length - 1; index >= 0; index -= 1) {
    const match = searchState.matches[index]!;
    if (replacement.length > 0) {
      const marks = getReplacementMarks(tr.doc, match.from, match.to);
      tr.replaceWith(match.from, match.to, schema.text(replacement, marks));
    } else {
      tr.delete(match.from, match.to);
    }
  }
  view.dispatch(tr);
  return searchState.matches.length;
}

/** Extract single-line selected text for Cmd/Ctrl+F prefill; returns undefined for empty or multi-line selections. */
export function getSearchPrefillFromSelection(state: EditorState): string | undefined {
  const { selection } = state;
  if (!(selection instanceof TextSelection) || selection.empty) return undefined;
  const text = state.doc.textBetween(selection.from, selection.to, "\n");
  if (!text || text.includes("\n") || text.length > MAX_PREFILL_LENGTH) return undefined;
  return text;
}

/** Expand any collapsed toggle ancestors containing the match and scroll it into view. */
export function scrollSearchMatchIntoView(view: EditorView, match: BlockEditorSearchMatch): void {
  try {
    const resolved = view.domAtPos(match.from);
    const startElement = resolved.node instanceof Element ? resolved.node : resolved.node.parentElement;
    if (startElement) {
      // Expand collapsed ancestor toggle blocks from outermost to innermost so the match becomes visible.
      const toggles: HTMLButtonElement[] = [];
      for (let outer = startElement.closest<HTMLElement>(".bn-block-outer"); outer; outer = outer.parentElement?.closest<HTMLElement>(".bn-block-outer") ?? null) {
        const button = outer.querySelector<HTMLButtonElement>(
          ':scope > .bn-block > .bn-block-content .bn-toggle-wrapper[data-show-children="false"] > .bn-toggle-button',
        );
        if (button && !button.contains(startElement)) toggles.unshift(button);
      }
      for (const button of toggles) button.click();
    }
    const activeDom = view.dom.querySelector<HTMLElement>(".block-editor-search-match-active") ?? startElement;
    if (activeDom && typeof activeDom.scrollIntoView === "function") {
      activeDom.scrollIntoView({ block: "center", inline: "nearest" });
    }
  } catch {
    // Ignore transient DOM mapping misses when the view is detaching.
  }
}

export function createBlockEditorSearchExtension(
  onStateChange?: (state: BlockEditorSearchState) => void,
  onEditableChange?: (editable: boolean) => void,
) {
  return createExtension(() => ({
    key: BLOCK_EDITOR_SEARCH_EXTENSION_KEY,
    prosemirrorPlugins: [new Plugin<BlockEditorSearchState>({
      key: blockEditorSearchPluginKey,
      state: {
        init: () => emptySearchState(),
        apply(tr, prev, _oldState, newState) {
          const action = tr.getMeta(blockEditorSearchPluginKey) as BlockEditorSearchAction | undefined;
          if (action) {
            if (action.type === "close") {
              return prev.open ? emptySearchState(prev.query) : prev;
            }
            if (action.type === "open") {
              const nextQuery: BlockEditorSearchQuery = { ...prev.query, ...action.query };
              const matches = findDocumentMatches(newState.doc, nextQuery);
              const activeIndex = pickNearestMatchIndex(matches, newState.selection.from);
              return {
                open: true,
                query: nextQuery,
                matches,
                activeIndex,
                decorations: buildSearchDecorations(newState.doc, matches, activeIndex),
              };
            }
            if (action.type === "update") {
              const nextQuery: BlockEditorSearchQuery = { ...prev.query, ...action.query };
              const matches = prev.open ? findDocumentMatches(newState.doc, nextQuery) : [];
              const anchor = prev.activeIndex >= 0 && prev.matches[prev.activeIndex]
                ? prev.matches[prev.activeIndex]!.from
                : newState.selection.from;
              const activeIndex = prev.open ? pickNearestMatchIndex(matches, anchor) : -1;
              return {
                open: prev.open,
                query: nextQuery,
                matches,
                activeIndex,
                decorations: prev.open ? buildSearchDecorations(newState.doc, matches, activeIndex) : DecorationSet.empty,
              };
            }
            if (action.type === "afterReplace") {
              if (!prev.open || prev.query.query.length === 0) return prev;
              const matches = findDocumentMatches(newState.doc, prev.query);
              const activeIndex = pickNextMatchAfter(matches, action.nextFrom);
              return {
                ...prev,
                matches,
                activeIndex,
                decorations: buildSearchDecorations(newState.doc, matches, activeIndex),
              };
            }
            if (action.type === "navigate") {
              if (!prev.open || prev.matches.length === 0) return prev;
              const count = prev.matches.length;
              const activeIndex = prev.activeIndex < 0
                ? (action.delta > 0 ? 0 : count - 1)
                : (prev.activeIndex + action.delta + count) % count;
              return {
                ...prev,
                activeIndex,
                decorations: buildSearchDecorations(newState.doc, prev.matches, activeIndex),
              };
            }
          }
          if (tr.docChanged && prev.open && prev.query.query.length > 0) {
            const matches = findDocumentMatches(newState.doc, prev.query);
            const prevActive = prev.activeIndex >= 0 ? prev.matches[prev.activeIndex] : undefined;
            const mappedAnchor = prevActive ? tr.mapping.map(prevActive.from) : newState.selection.from;
            const activeIndex = pickNearestMatchIndex(matches, mappedAnchor, true);
            return {
              ...prev,
              matches,
              activeIndex,
              decorations: buildSearchDecorations(newState.doc, matches, activeIndex),
            };
          }
          return prev;
        },
      },
      props: {
        decorations: state => getBlockEditorSearchState(state).decorations,
      },
      view(view) {
        let last = getBlockEditorSearchState(view.state);
        let lastEditable = view.editable;
        return {
          update(nextView) {
            const current = getBlockEditorSearchState(nextView.state);
            if (current !== last) {
              last = current;
              onStateChange?.(current);
            }
            if (nextView.editable !== lastEditable) {
              lastEditable = nextView.editable;
              onEditableChange?.(lastEditable);
            }
          },
        };
      },
    })],
  }));
}

interface SearchHostEntry {
  readonly surface: HTMLElement;
  readonly open: () => void;
}

const searchHosts = new Set<SearchHostEntry>();

export function registerBlockEditorSearchHost(surface: HTMLElement, open: () => void): () => void {
  const entry: SearchHostEntry = { surface, open };
  searchHosts.add(entry);
  return () => { searchHosts.delete(entry); };
}

/** Open search in the active block editor matching the toolbar/origin context. */
export function requestActiveBlockEditorSearch(origin?: Element | null): boolean {
  const active = [...searchHosts].filter(entry => entry.surface.isConnected && isEditorSurfaceActive(entry.surface));
  if (active.length === 0) return false;
  if (origin) {
    const originDialog = origin.closest(".note-floating-window, [role=\"dialog\"]");
    const scoped = originDialog
      ? active.filter(entry => originDialog.contains(entry.surface))
      : active.filter(entry => !entry.surface.closest(".note-floating-window, [role=\"dialog\"]"));
    if (scoped.length === 1) {
      scoped[0]!.open();
      return true;
    }
    if (scoped.length > 1) {
      for (let ancestor: Element | null = origin; ancestor; ancestor = ancestor.parentElement) {
        const within = scoped.filter(entry => ancestor!.contains(entry.surface));
        if (within.length === 1) {
          within[0]!.open();
          return true;
        }
      }
      const focused = scoped.find(entry => entry.surface.contains(origin.ownerDocument.activeElement));
      (focused ?? scoped[scoped.length - 1]!).open();
      return true;
    }
  }
  const focused = active.find(entry => entry.surface.contains(entry.surface.ownerDocument.activeElement));
  (focused ?? active[active.length - 1]!).open();
  return true;
}
