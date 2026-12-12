import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { usePopoverStore } from "@ariakit/react";
import { TextSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import type { Extension, ExtensionFactoryInstance } from "@blocknote/core";
import { EditorSearchBar } from "../editor-search/EditorSearchBar";
import { createEditorSearchHistory, type EditorSearchHistory } from "../editor-search/editorSearchHistory";
import { Popover } from "../overlay/OverlayPopup";
import { BlockSetSelection } from "./BlockSetSelection";
import { useEditorReadOnly } from "./EditorReadOnly";
import { getEditorOverlayTarget, getEditorScrollContainer, isEditorSurfaceActive, ownsEditorElement } from "./editorSurface";
import {
  BLOCK_EDITOR_SEARCH_EXTENSION_KEY,
  createBlockEditorSearchExtension,
  DEFAULT_BLOCK_EDITOR_SEARCH_QUERY,
  dispatchBlockEditorSearch,
  getBlockEditorSearchState,
  getSearchPrefillFromSelection,
  registerBlockEditorSearchHost,
  replaceActiveSearchMatch,
  replaceAllSearchMatches,
  scrollSearchMatchIntoView,
  type BlockEditorSearchState,
} from "./blockEditorSearch";
import "./BlockEditorSearchBar.css";

interface SearchableBlockEditor {
  readonly domElement: HTMLElement | undefined;
  readonly prosemirrorView: EditorView;
  readonly isEditable: boolean;
  registerExtension(extension: Extension | ExtensionFactoryInstance): void;
  unregisterExtension(extension: string): void;
}

const blockSearchHistories = new WeakMap<EditorView, EditorSearchHistory>();

function isReplaceShortcut(event: KeyboardEvent): boolean {
  const key = event.key.toLowerCase();
  const isF = event.code === "KeyF" || key === "f";
  // macOS: Cmd+Option+F (never hijack system Cmd+H).
  if (event.metaKey && event.altKey && !event.ctrlKey && !event.shiftKey && isF) return true;
  // Windows/Linux: Ctrl+H or Ctrl+Alt+F.
  if (event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && key === "h") return true;
  if (event.ctrlKey && event.altKey && !event.metaKey && !event.shiftKey && isF) return true;
  return false;
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target.closest("input, textarea, select")) return true;
  const editable = target.closest<HTMLElement>("[contenteditable]");
  return editable !== null && editable.contentEditable !== "false";
}

function getDialogScope(element: Element | null): Element | null {
  return element?.closest('.note-floating-window, [role="dialog"]') ?? null;
}

function hasBlockingModal(ownerDocument: Document): boolean {
  return ownerDocument.querySelector('dialog[open], [aria-modal="true"]') !== null;
}

function isFindShortcutOwner(
  surface: HTMLElement,
  panel: HTMLElement | null,
  target: EventTarget | null,
): boolean {
  if (!surface.isConnected || !isEditorSurfaceActive(surface)) return false;
  const targetElement = target instanceof Element ? target : null;
  if (panel && targetElement && panel.contains(targetElement)) return true;
  if (targetElement && ownsEditorElement(surface, targetElement)) return true;
  if (targetElement?.closest(".block-editor") && targetElement.closest(".block-editor") !== surface) return false;
  if (targetElement?.closest('[role="search"]')) return false;
  if (isEditableElement(target)) return false;
  const surfaceDialog = getDialogScope(surface);
  const targetDialog = getDialogScope(targetElement);
  if (targetDialog !== surfaceDialog) return false;
  const scopeRoot = surfaceDialog ?? surface.ownerDocument;
  const activeSurfaces = [...scopeRoot.querySelectorAll<HTMLElement>(".block-editor")]
    .filter(candidate => candidate.isConnected
      && isEditorSurfaceActive(candidate)
      && getDialogScope(candidate) === surfaceDialog);
  return activeSurfaces.length > 0 && activeSurfaces[activeSurfaces.length - 1] === surface;
}

export function BlockEditorSearchBar({ editor, readOnly = false }: {
  readonly editor: SearchableBlockEditor;
  readonly readOnly?: boolean | undefined;
}): React.JSX.Element {
  const contextReadOnly = useEditorReadOnly();
  const isReadOnly = readOnly || contextReadOnly;
  const [editorEditable, setEditorEditable] = useState<boolean>(() => editor.isEditable);
  const canReplace = !isReadOnly && editorEditable;
  const [searchState, setSearchState] = useState<BlockEditorSearchState>(() => ({
    open: false,
    query: DEFAULT_BLOCK_EDITOR_SEARCH_QUERY,
    matches: [],
    activeIndex: -1,
    decorations: getBlockEditorSearchState(editor.prosemirrorView.state).decorations,
  }));
  const [replaceExpanded, setReplaceExpanded] = useState(false);
  const [replacement, setReplacement] = useState("");
  const history = useMemo(() => {
    const view = editor.prosemirrorView;
    const existing = blockSearchHistories.get(view);
    if (existing) return existing;
    const created = createEditorSearchHistory();
    blockSearchHistories.set(view, created);
    return created;
  }, [editor]);
  const inputRef = useRef<HTMLInputElement>(null);
  const replaceInputRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const openRef = useRef(searchState.open);
  openRef.current = searchState.open;
  const readOnlyRef = useRef(isReadOnly);
  readOnlyRef.current = isReadOnly;
  const replacementRef = useRef(replacement);
  replacementRef.current = replacement;

  const canReplaceNow = useCallback(
    () => !readOnlyRef.current && editor.isEditable && editor.prosemirrorView.editable,
    [editor],
  );

  // Keep editable mirror in sync after parent BlockEditor's layout effect updates editor.isEditable.
  useEffect(() => {
    setEditorEditable(editor.isEditable);
  }, [editor, isReadOnly]);

  // Collapse replace controls immediately if the surface becomes read-only or locked.
  useEffect(() => {
    if (!canReplace) setReplaceExpanded(false);
  }, [canReplace]);

  const getSurface = useCallback((): HTMLElement | null => {
    const dom = editor.domElement ?? editor.prosemirrorView.dom;
    return dom.closest<HTMLElement>(".block-editor");
  }, [editor]);

  // Register the ProseMirror search plugin (view-only inline decorations).
  useLayoutEffect(() => {
    const extension = createBlockEditorSearchExtension(
      next => { setSearchState(next); },
      editable => { setEditorEditable(editable); },
    );
    editor.registerExtension(extension());
    setSearchState(getBlockEditorSearchState(editor.prosemirrorView.state));
    setEditorEditable(editor.isEditable);
    return () => {
      editor.unregisterExtension(BLOCK_EDITOR_SEARCH_EXTENSION_KEY);
    };
  }, [editor]);

  // Expose search-open marker on the editor surface so outer floating windows
  // respect layered Escape cancellation even when focus is inside the document.
  useLayoutEffect(() => {
    const surface = getSurface();
    if (!surface) return;
    if (searchState.open) surface.dataset.searchOpen = "true";
    else delete surface.dataset.searchOpen;
    return () => { delete surface.dataset.searchOpen; };
  }, [getSurface, searchState.open]);

  const scrollActiveMatch = useCallback(() => {
    const view = editor.prosemirrorView;
    const current = getBlockEditorSearchState(view.state);
    const active = current.activeIndex >= 0 ? current.matches[current.activeIndex] : undefined;
    if (active) scrollSearchMatchIntoView(view, active);
  }, [editor]);

  const focusField = useCallback((ref: React.RefObject<HTMLInputElement | null>, selectAll: boolean) => {
    const apply = () => {
      const input = ref.current;
      if (!input) return;
      input.focus({ preventScroll: true });
      if (selectAll) input.select();
    };
    apply();
    queueMicrotask(apply);
  }, []);

  const openSearch = useCallback((options?: { readonly expandReplace?: boolean }) => {
    const view = editor.prosemirrorView;
    const prefill = getSearchPrefillFromSelection(view.state);
    dispatchBlockEditorSearch(view, prefill !== undefined ? { type: "open", query: { query: prefill } } : { type: "open" });
    scrollActiveMatch();
    const shouldExpandReplace = Boolean(options?.expandReplace && canReplaceNow());
    if (shouldExpandReplace) setReplaceExpanded(true);
    const hasActiveQuery = (prefill ?? getBlockEditorSearchState(view.state).query.query).length > 0;
    focusField(shouldExpandReplace && hasActiveQuery ? replaceInputRef : inputRef, true);
  }, [canReplaceNow, editor, focusField, scrollActiveMatch]);

  const handleReplaceCurrent = useCallback(() => {
    if (!canReplaceNow()) {
      setReplaceExpanded(false);
      return;
    }
    if (replaceActiveSearchMatch(editor.prosemirrorView, replacementRef.current)) {
      scrollActiveMatch();
    }
  }, [canReplaceNow, editor, scrollActiveMatch]);

  const handleReplaceAll = useCallback(() => {
    if (!canReplaceNow()) {
      setReplaceExpanded(false);
      return;
    }
    if (replaceAllSearchMatches(editor.prosemirrorView, replacementRef.current) > 0) {
      scrollActiveMatch();
    }
  }, [canReplaceNow, editor, scrollActiveMatch]);

  const toggleReplaceExpanded = useCallback(() => {
    if (!canReplaceNow()) {
      setReplaceExpanded(false);
      return;
    }
    setReplaceExpanded(prev => {
      const next = !prev;
      if (next) {
        const hasActiveQuery = getBlockEditorSearchState(editor.prosemirrorView.state).query.query.length > 0;
        if (hasActiveQuery) focusField(replaceInputRef, true);
      }
      return next;
    });
  }, [canReplaceNow, editor, focusField]);

  const closeSearch = useCallback((restoreFocus: boolean) => {
    const view = editor.prosemirrorView;
    const current = getBlockEditorSearchState(view.state);
    const active = current.activeIndex >= 0 ? current.matches[current.activeIndex] : undefined;
    if (restoreFocus && active) {
      try {
        const clampedFrom = Math.min(active.from, view.state.doc.content.size);
        const clampedTo = Math.min(active.to, view.state.doc.content.size);
        const selection = TextSelection.create(view.state.doc, clampedFrom, clampedTo);
        view.dispatch(view.state.tr.setSelection(selection).setMeta("addToHistory", false));
      } catch {
        // Fallback to keeping the current selection when the match is non-selectable.
      }
    }
    dispatchBlockEditorSearch(view, { type: "close" });
    if (restoreFocus) view.focus();
  }, [editor]);

  const navigate = useCallback((delta: 1 | -1) => {
    const view = editor.prosemirrorView;
    dispatchBlockEditorSearch(view, { type: "navigate", delta });
    scrollActiveMatch();
  }, [editor, scrollActiveMatch]);

  const updateQuery = useCallback((patch: Partial<BlockEditorSearchState["query"]>) => {
    const view = editor.prosemirrorView;
    dispatchBlockEditorSearch(view, { type: "update", query: patch });
    scrollActiveMatch();
  }, [editor, scrollActiveMatch]);

  // Register this editor so toolbar search buttons can open the active surface's search bar.
  useEffect(() => {
    const surface = getSurface();
    if (!surface) return;
    return registerBlockEditorSearchHost(surface, () => openSearch());
  }, [getSurface, openSearch]);

  // Auto-close the floating search bar if a retained editor tab becomes hidden or inert.
  useEffect(() => {
    const surface = getSurface();
    if (!surface) return;
    const retained = surface.closest<HTMLElement>(".retained-note-editor");
    if (!retained) return;
    const observer = new MutationObserver(() => {
      if (openRef.current && !isEditorSurfaceActive(surface)) {
        closeSearch(false);
      }
    });
    observer.observe(retained, { attributes: true, attributeFilter: ["hidden", "inert"] });
    return () => observer.disconnect();
  }, [closeSearch, getSurface]);

  // Keyboard shortcuts: Cmd/Ctrl+F, Cmd/Ctrl+G, Shift+Cmd/Ctrl+G, layered Escape.
  useEffect(() => {
    const surface = getSurface();
    if (!surface) return;
    const ownerWindow = surface.ownerDocument.defaultView;
    if (!ownerWindow) return;
    const blockSelectionEscapes = new WeakSet<KeyboardEvent>();
    const onKeyDownCapture = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !openRef.current) return;
      const selection = editor.prosemirrorView.state.selection;
      if (selection instanceof BlockSetSelection && selection.blockIds.length > 0) {
        blockSelectionEscapes.add(event);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (!surface.isConnected || !isEditorSurfaceActive(surface)) return;
      if (hasBlockingModal(surface.ownerDocument)) return;
      const key = event.key.toLowerCase();
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && key === "f") {
        if (!isFindShortcutOwner(surface, panelRef.current, event.target)) return;
        event.preventDefault();
        event.stopPropagation();
        openSearch();
        return;
      }
      if (isReplaceShortcut(event)) {
        if (!isFindShortcutOwner(surface, panelRef.current, event.target)) return;
        event.preventDefault();
        event.stopPropagation();
        openSearch({ expandReplace: true });
        return;
      }
      if (!openRef.current) return;
      if ((event.metaKey || event.ctrlKey) && !event.altKey && key === "g") {
        const target = event.target instanceof Element ? event.target : null;
        const inOwnPanel = Boolean(panelRef.current && target && panelRef.current.contains(target));
        const inOwnEditor = Boolean(target && ownsEditorElement(surface, target));
        if (!inOwnPanel && !inOwnEditor && !isFindShortcutOwner(surface, panelRef.current, event.target)) return;
        event.preventDefault();
        event.stopPropagation();
        navigate(event.shiftKey ? -1 : 1);
        return;
      }
      if (event.key === "Escape" && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
        const target = event.target instanceof Element ? event.target : null;
        const inOwnPanel = Boolean(panelRef.current && target && panelRef.current.contains(target));
        if (inOwnPanel) {
          event.preventDefault();
          event.stopPropagation();
          closeSearch(true);
          return;
        }
        const inOwnEditor = Boolean(target && ownsEditorElement(surface, target));
        const sameDialog = getDialogScope(target) === getDialogScope(surface);
        if (!inOwnEditor && !sameDialog) return;
        if (!inOwnEditor && event.defaultPrevented) return;
        if (target?.closest('[role="menu"], [role="listbox"], .bn-suggestion-menu, [aria-expanded="true"][aria-controls]')) return;
        const overlayTarget = getEditorOverlayTarget(surface);
        if (overlayTarget?.querySelector('[role="menu"], [role="listbox"], .bn-suggestion-menu')) return;
        // Layered cancel: let BlockHighlight clear multi-block selection first.
        if (blockSelectionEscapes.has(event)) return;
        const selection = editor.prosemirrorView.state.selection;
        if (selection instanceof BlockSetSelection && selection.blockIds.length > 0) return;
        event.preventDefault();
        event.stopPropagation();
        closeSearch(true);
      }
    };
    ownerWindow.addEventListener("keydown", onKeyDownCapture, true);
    ownerWindow.addEventListener("keydown", onKeyDown);
    return () => {
      ownerWindow.removeEventListener("keydown", onKeyDownCapture, true);
      ownerWindow.removeEventListener("keydown", onKeyDown);
    };
  }, [closeSearch, editor, getSurface, navigate, openSearch]);

  const searchPopover = usePopoverStore({ open: searchState.open, placement: "bottom-end" });

  const getAnchorRect = useCallback((): { x: number; y: number; width: number; height: number } | null => {
    const surface = getSurface();
    if (!surface) return null;
    const container = getEditorScrollContainer(surface) ?? surface;
    const rect = container.getBoundingClientRect();
    const fallback = rect.width === 0 && rect.height === 0 ? surface.getBoundingClientRect() : rect;
    return {
      x: Math.max(0, fallback.right - 16),
      y: Math.max(0, fallback.top + 10),
      width: 0,
      height: 0,
    };
  }, [getSurface]);

  if (!searchState.open) return <></>;

  const hasQuery = searchState.query.query.length > 0;
  const total = searchState.matches.length;
  const hasMatches = total > 0;
  const showReplace = canReplace && replaceExpanded;
  const statusText = !hasQuery
    ? ""
    : hasMatches
      ? `${searchState.activeIndex + 1} / ${total}`
      : "无结果";

  return (
    <Popover
      store={searchPopover}
      fixed
      modal={false}
      hideOnInteractOutside={false}
      hideOnEscape={false}
      autoFocusOnHide={false}
      initialFocus={inputRef}
      getAnchorRect={getAnchorRect}
      gutter={0}
      className="block-editor-search-popover"
      data-replaceable={canReplace ? "true" : "false"}
      role="search"
      aria-label="在笔记中查找"
    >
      <EditorSearchBar
        panelRef={panelRef}
        query={searchState.query.query}
        onQueryChange={value => updateQuery({ query: value })}
        searchInputRef={inputRef}
        caseSensitive={{
          active: searchState.query.caseSensitive,
          onToggle: () => updateQuery({ caseSensitive: !searchState.query.caseSensitive }),
        }}
        wholeWord={{
          active: searchState.query.wholeWord,
          onToggle: () => updateQuery({ wholeWord: !searchState.query.wholeWord }),
        }}
        statusText={statusText}
        statusEmpty={hasQuery && !hasMatches}
        canNavigate={hasMatches}
        onFindPrevious={() => navigate(-1)}
        onFindNext={() => navigate(1)}
        onClose={() => closeSearch(true)}
        replaceMode={canReplace ? "enabled" : "hidden"}
        replaceExpanded={showReplace}
        onToggleReplaceExpanded={toggleReplaceExpanded}
        replacement={replacement}
        onReplacementChange={setReplacement}
        replaceInputRef={replaceInputRef}
        canReplaceMatches={hasMatches && canReplace}
        onReplaceCurrent={handleReplaceCurrent}
        onReplaceAll={handleReplaceAll}
        history={history}
      />
    </Popover>
  );
}
