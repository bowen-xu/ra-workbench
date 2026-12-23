import {
  Component,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, ListTree, Minus } from "lucide-react";
import type {
  NoteExtensionEditorHandle,
  NoteTocExtensionContext,
  NoteTocSectionContribution,
} from "@research-assistant/workbench-sdk/domain-capabilities";
import { Button, ScrollArea, Separator } from "../../ui";
import { ControlHint } from "../ControlHint";
import type { EditorView } from "@tiptap/pm/view";
import type { BlockTreeNode } from "./blockSelectionRoots";
import {
  extractBlockEditorToc,
  findSelectionHeadingId,
  partitionTocSections,
  sameTocOutline,
  type BlockEditorTocOptions,
} from "./blockEditorToc";
import { createNoteExtensionEditorHandle, type NoteExtensionEditorBridge } from "./noteEditorExtensions";
import { useOptionalNoteEditorExtensions } from "./NoteEditorExtensionsContext";
import { getEditorOverlayTarget, getEditorScrollContainer, isEditorSurfaceActive } from "./editorSurface";
import "./BlockEditorTocPanel.css";

const WIDE_VIEWPORT_MIN_PX = 920;
const PANEL_WIDTH_PX = 248;
const DEFAULT_TOP_PX = 16;
const DEFAULT_RIGHT_PX = 16;
const SEARCH_COLLISION_GAP_PX = 8;

interface TocGeometry {
  readonly top: number;
  readonly right: number;
  readonly containerWidth: number;
  readonly maxHeight: string;
}

const DEFAULT_GEOMETRY: TocGeometry = {
  top: DEFAULT_TOP_PX,
  right: DEFAULT_RIGHT_PX,
  containerWidth: 0,
  maxHeight: "min(420px, calc(100dvh - 140px))",
};

interface SectionBoundaryProps {
  readonly sectionId: string;
  readonly title?: string | undefined;
  readonly children: ReactNode;
}

interface SectionBoundaryState {
  readonly hasError: boolean;
}

class TocSectionErrorBoundary extends Component<SectionBoundaryProps, SectionBoundaryState> {
  override state: SectionBoundaryState = { hasError: false };

  static getDerivedStateFromError(): SectionBoundaryState {
    return { hasError: true };
  }

  override componentDidUpdate(prevProps: SectionBoundaryProps): void {
    if (prevProps.sectionId !== this.props.sectionId && this.state.hasError) {
      this.setState({ hasError: false });
    }
  }

  override render(): ReactNode {
    if (this.state.hasError) {
      const label = this.props.title || this.props.sectionId;
      return (
        <div className="block-editor-toc-panel__section-error" role="status">
          <AlertTriangle size={13} aria-hidden="true" />
          <span>{`扩展区块「${label}」不可用`}</span>
        </div>
      );
    }
    return this.props.children;
  }
}

function TocSectionContent({
  section,
  context,
}: {
  readonly section: NoteTocSectionContribution;
  readonly context: NoteTocExtensionContext;
}): React.JSX.Element {
  const rendered = section.render(context);
  if (rendered === null || rendered === undefined || rendered === false) {
    return <></>;
  }
  return (
    <section className="block-editor-toc-panel__section" data-toc-section-id={section.id}>
      {section.title && (
        <div className="block-editor-toc-panel__section-title">{section.title}</div>
      )}
      <div className="block-editor-toc-panel__section-body">
        {rendered}
      </div>
    </section>
  );
}

function getOverlayScopeKey(element: Element | null): Element | null {
  return element?.closest('[data-overlay-scope], .note-floating-window, [role="dialog"]') ?? null;
}

function findOverlappingSearchRect(
  surface: HTMLElement,
  containerRect: DOMRect,
): DOMRect | undefined {
  const surfaceScope = getOverlayScopeKey(surface);
  const popovers = [...surface.ownerDocument.querySelectorAll<HTMLElement>(".block-editor-search-popover")];
  for (const popover of popovers) {
    if (!popover.isConnected) continue;
    const popoverScope = getOverlayScopeKey(popover);
    if (surfaceScope !== popoverScope) continue;
    const rect = popover.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    if (containerRect.width > 0) {
      const horizontallyNearRight = rect.right >= containerRect.left && rect.left <= containerRect.right;
      if (!horizontallyNearRight) continue;
    }
    return rect;
  }
  return undefined;
}

function findStickyHeaderBottom(
  scrollContainer: HTMLElement,
  containerRect: DOMRect,
): number | undefined {
  if (containerRect.width <= 0 || containerRect.height <= 0) return undefined;
  const candidates = new Set<HTMLElement>(scrollContainer.querySelectorAll<HTMLElement>(".workbench-workspace-header"));
  for (const child of scrollContainer.children) {
    if (child instanceof HTMLElement && child.tagName === "HEADER") candidates.add(child);
  }
  let maxBottom: number | undefined;
  for (const header of candidates) {
    if (!header.isConnected) continue;
    const rect = header.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    // Only avoid headers pinned near the top of the scroll container.
    if (rect.top > containerRect.top + 16 || rect.bottom <= containerRect.top) continue;
    if (rect.right < containerRect.left || rect.left > containerRect.right) continue;
    maxBottom = maxBottom === undefined ? rect.bottom : Math.max(maxBottom, rect.bottom);
  }
  return maxBottom;
}

function measureTocGeometry(surface: HTMLElement): TocGeometry {
  const scrollContainer = getEditorScrollContainer(surface) ?? surface;
  const rawContainerRect = scrollContainer.getBoundingClientRect();
  const surfaceRect = surface.getBoundingClientRect();
  const rect = rawContainerRect.width === 0 && rawContainerRect.height === 0 ? surfaceRect : rawContainerRect;
  const ownerWindow = surface.ownerDocument.defaultView;
  const viewportWidth = ownerWindow?.innerWidth ?? 0;

  let top = rect.height > 0 ? Math.max(12, rect.top + DEFAULT_TOP_PX) : DEFAULT_TOP_PX;
  const headerBottom = findStickyHeaderBottom(scrollContainer, rect);
  if (headerBottom !== undefined) {
    top = Math.max(top, headerBottom + SEARCH_COLLISION_GAP_PX);
  }
  const right = rect.width > 0 && viewportWidth > 0
    ? Math.max(12, viewportWidth - rect.right + DEFAULT_RIGHT_PX)
    : DEFAULT_RIGHT_PX;

  const searchRect = findOverlappingSearchRect(surface, rect);
  if (searchRect) {
    top = Math.max(top, searchRect.bottom + SEARCH_COLLISION_GAP_PX);
  }

  const maxHeight = `min(420px, calc(100dvh - ${Math.round(top + 24)}px))`;
  return {
    top: Math.round(top),
    right: Math.round(right),
    containerWidth: rect.width,
    maxHeight,
  };
}

function sameGeometry(left: TocGeometry, right: TocGeometry): boolean {
  return left.top === right.top
    && left.right === right.right
    && left.containerWidth === right.containerWidth
    && left.maxHeight === right.maxHeight;
}

export interface TocBlockEditor {
  readonly document: readonly BlockTreeNode[];
  readonly domElement: HTMLElement | undefined;
  readonly prosemirrorView: EditorView;
  readonly isEditable: boolean;
  onChange(callback: () => void): () => void;
  onSelectionChange(callback: () => void): () => void;
}

export interface BlockEditorTocPanelProps {
  readonly editor: TocBlockEditor;
  readonly toc?: boolean | BlockEditorTocOptions | undefined;
  readonly overlayTarget?: HTMLElement | undefined;
  readonly surfaceRef?: RefObject<HTMLElement | null> | undefined;
}

export function BlockEditorTocPanel({
  editor,
  toc = true,
  overlayTarget,
  surfaceRef,
}: BlockEditorTocPanelProps): React.JSX.Element {
  const enabled = toc !== false && (typeof toc !== "object" || toc.enabled !== false);
  const panelTitle = (typeof toc === "object" && toc.title) || "目录";
  const defaultOpenOverride = typeof toc === "object" ? toc.defaultOpen : undefined;

  const extensions = useOptionalNoteEditorExtensions();
  const tocSections = extensions?.tocSections ?? [];

  const [surface, setSurface] = useState<HTMLElement | null>(null);
  const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(overlayTarget ?? null);
  const [activeSurface, setActiveSurface] = useState(false);
  const [geometry, setGeometry] = useState<TocGeometry>(DEFAULT_GEOMETRY);
  const [userOpen, setUserOpen] = useState<boolean | undefined>(undefined);
  const [activeHeadingId, setActiveHeadingId] = useState<string | undefined>(undefined);
  const instanceEditorId = useRef<string>(
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `toc-${Math.random().toString(36).slice(2)}`,
  );

  // Discover the editor surface and portal target cleanly.
  useLayoutEffect(() => {
    if (!enabled) {
      setSurface(null);
      setPortalTarget(null);
      return;
    }
    const dom = editor.domElement ?? editor.prosemirrorView.dom;
    const nextSurface = surfaceRef?.current ?? dom.closest<HTMLElement>(".block-editor");
    setSurface(nextSurface);
    setPortalTarget(overlayTarget ?? (nextSurface ? getEditorOverlayTarget(nextSurface) ?? null : null));
  }, [editor, enabled, overlayTarget, surfaceRef]);

  // Synchronous heading outline via editor.onChange + useSyncExternalStore.
  const outlineStore = useMemo(() => {
    let current = extractBlockEditorToc(editor.document);
    const listeners = new Set<() => void>();
    let stopEditor: (() => void) | undefined;
    const refresh = () => {
      const next = extractBlockEditorToc(editor.document);
      if (!sameTocOutline(current, next)) {
        current = next;
        for (const listener of [...listeners]) listener();
      }
    };
    return {
      getSnapshot: () => current,
      subscribe: (listener: () => void) => {
        if (listeners.size === 0) {
          stopEditor = editor.onChange(refresh);
        }
        listeners.add(listener);
        refresh();
        return () => {
          listeners.delete(listener);
          if (listeners.size === 0) {
            stopEditor?.();
            stopEditor = undefined;
          }
        };
      },
    };
  }, [editor]);

  const headings = useSyncExternalStore(
    outlineStore.subscribe,
    outlineStore.getSnapshot,
    outlineStore.getSnapshot,
  );

  // Sync active surface status after every React commit so parent hidden/inert
  // prop transitions restore or hide the portal synchronously inside act().
  useLayoutEffect(() => {
    if (!enabled || !surface) {
      setActiveSurface(prev => (prev ? false : prev));
      return;
    }
    const nowActive = surface.isConnected && isEditorSurfaceActive(surface);
    setActiveSurface(prev => (prev === nowActive ? prev : nowActive));
  });

  // Observe imperative hidden/inert mutations on the surface and its ancestors.
  useLayoutEffect(() => {
    if (!enabled || !surface) return;
    const syncActive = () => {
      const nowActive = surface.isConnected && isEditorSurfaceActive(surface);
      setActiveSurface(prev => (prev === nowActive ? prev : nowActive));
    };
    const observer = new MutationObserver(syncActive);
    observer.observe(surface, { attributes: true, attributeFilter: ["hidden", "inert"] });
    for (let ancestor = surface.parentElement; ancestor; ancestor = ancestor.parentElement) {
      observer.observe(ancestor, { attributes: true, attributeFilter: ["hidden", "inert"] });
    }
    return () => observer.disconnect();
  }, [enabled, surface]);

  // Measure container geometry and avoid overlapping BlockEditorSearchBar.
  useLayoutEffect(() => {
    if (!enabled || !surface || !activeSurface) return;
    const ownerDoc = surface.ownerDocument;
    const ownerWindow = ownerDoc.defaultView;
    const scrollContainer = getEditorScrollContainer(surface) ?? surface;
    const updateGeometry = () => {
      const next = measureTocGeometry(surface);
      setGeometry(prev => (sameGeometry(prev, next) ? prev : next));
    };
    updateGeometry();

    const resizeObserver = typeof ResizeObserver === "function"
      ? new ResizeObserver(updateGeometry)
      : undefined;
    resizeObserver?.observe(scrollContainer);
    if (scrollContainer !== surface) resizeObserver?.observe(surface);

    const searchPopovers = new Set<Element>();
    const syncPopoverObservers = () => {
      for (const el of [...searchPopovers]) {
        if (!el.isConnected) searchPopovers.delete(el);
      }
      for (const popover of ownerDoc.querySelectorAll(".block-editor-search-popover")) {
        if (!searchPopovers.has(popover)) {
          searchPopovers.add(popover);
          resizeObserver?.observe(popover);
        }
      }
    };
    syncPopoverObservers();

    const surfaceObserver = new MutationObserver(() => {
      syncPopoverObservers();
      updateGeometry();
    });
    surfaceObserver.observe(surface, { attributes: true, attributeFilter: ["data-search-open"] });

    const docObserver = new MutationObserver((mutations) => {
      let relevant = false;
      for (const mutation of mutations) {
        if (mutation.type === "childList") {
          for (const node of [...mutation.addedNodes, ...mutation.removedNodes]) {
            if (node instanceof Element && (node.matches(".block-editor-search-popover") || node.querySelector(".block-editor-search-popover"))) {
              relevant = true;
              break;
            }
          }
        }
        if (relevant) break;
      }
      if (relevant) {
        syncPopoverObservers();
        updateGeometry();
      }
    });
    if (ownerDoc.body) {
      docObserver.observe(ownerDoc.body, { childList: true, subtree: true });
    }
    ownerWindow?.addEventListener("resize", updateGeometry);

    return () => {
      resizeObserver?.disconnect();
      surfaceObserver.disconnect();
      docObserver.disconnect();
      ownerWindow?.removeEventListener("resize", updateGeometry);
    };
  }, [enabled, surface, activeSurface]);

  // Track active heading on scroll and editor selection changes.
  useEffect(() => {
    if (!enabled || !surface || !activeSurface || headings.length === 0) {
      if (headings.length === 0) setActiveHeadingId(undefined);
      return;
    }

    const updateFromScroll = () => {
      const scrollContainer = getEditorScrollContainer(surface);
      const containerRect = scrollContainer?.getBoundingClientRect();
      const headerBottom = scrollContainer && containerRect
        ? findStickyHeaderBottom(scrollContainer, containerRect)
        : undefined;
      const threshold = (headerBottom ?? containerRect?.top ?? 0) + 48;
      let candidate = headings[0]?.id;
      for (const item of headings) {
        const el = surface.querySelector<HTMLElement>(`[data-id="${CSS.escape(item.id)}"]`);
        if (!el) continue;
        if (el.getBoundingClientRect().top <= threshold) {
          candidate = item.id;
        }
      }
      if (candidate) setActiveHeadingId(candidate);
    };

    const updateFromSelection = () => {
      const bridge = editor as unknown as Partial<NoteExtensionEditorBridge>;
      const cursorBlockId = typeof bridge.getTextCursorPosition === "function"
        ? bridge.getTextCursorPosition().block.id
        : undefined;
      const selectedHeading = findSelectionHeadingId(editor.document, cursorBlockId);
      if (selectedHeading) setActiveHeadingId(selectedHeading);
    };

    setActiveHeadingId(prev => (prev && headings.some(h => h.id === prev) ? prev : headings[0]?.id));
    const scrollContainer = getEditorScrollContainer(surface);
    scrollContainer?.addEventListener("scroll", updateFromScroll, { passive: true });
    const stopSelection = editor.onSelectionChange(updateFromSelection);

    return () => {
      scrollContainer?.removeEventListener("scroll", updateFromScroll);
      stopSelection();
    };
  }, [enabled, surface, activeSurface, editor, headings]);

  const scrollToHeading = useCallback((headingId: string) => {
    setActiveHeadingId(headingId);
    if (!surface) return;
    const target = surface.querySelector<HTMLElement>(`[data-id="${CSS.escape(headingId)}"]`);
    if (!target) return;
    const prefersReducedMotion = surface.ownerDocument.defaultView?.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    const behavior: ScrollBehavior = prefersReducedMotion ? "auto" : "smooth";
    const scrollContainer = getEditorScrollContainer(surface);
    if (scrollContainer && typeof scrollContainer.scrollTo === "function") {
      const containerRect = scrollContainer.getBoundingClientRect();
      const targetRect = target.getBoundingClientRect();
      if (containerRect.height > 0 && targetRect.height > 0) {
        const headerBottom = findStickyHeaderBottom(scrollContainer, containerRect);
        const topClearance = headerBottom !== undefined
          ? (headerBottom - containerRect.top) + DEFAULT_TOP_PX
          : DEFAULT_TOP_PX;
        const nextTop = Math.max(0, scrollContainer.scrollTop + (targetRect.top - containerRect.top) - topClearance);
        scrollContainer.scrollTo({ top: nextTop, behavior });
        return;
      }
    }
    target.scrollIntoView({ block: "start", behavior });
  }, [surface]);

  const fallbackHandle = useMemo<NoteExtensionEditorHandle>(() => createNoteExtensionEditorHandle({
    editor: editor as unknown as NoteExtensionEditorBridge,
    getDocumentId: () => extensions?.documentId,
    isReadOnly: () => extensions?.readOnly ?? !editor.isEditable,
  }), [editor, extensions?.documentId, extensions?.readOnly]);

  const editorHandle = extensions?.editorHandle ?? fallbackHandle;
  const { top: topSections, bottom: bottomSections } = useMemo(
    () => partitionTocSections(tocSections),
    [tocSections],
  );

  const tocContext = useMemo<NoteTocExtensionContext>(() => ({
    editorId: instanceEditorId.current,
    documentId: extensions?.documentId,
    readOnly: extensions?.readOnly ?? !editor.isEditable,
    headings,
    occurrences: extensions?.occurrences ?? [],
    editor: editorHandle,
  }), [extensions?.documentId, extensions?.readOnly, editor.isEditable, headings, extensions?.occurrences, editorHandle]);

  if (!enabled || !surface || !portalTarget || !activeSurface) return <></>;

  const isWideViewport = geometry.containerWidth === 0 || geometry.containerWidth >= WIDE_VIEWPORT_MIN_PX;
  const hasContent = headings.length > 0 || tocSections.length > 0;
  const defaultOpen = defaultOpenOverride !== undefined
    ? (defaultOpenOverride && isWideViewport)
    : (isWideViewport && hasContent);
  const isOpen = userOpen ?? defaultOpen;

  const renderSection = (section: NoteTocSectionContribution) => (
    <TocSectionErrorBoundary key={section.id} sectionId={section.id} title={section.title}>
      <TocSectionContent section={section} context={tocContext} />
    </TocSectionErrorBoundary>
  );

  const content = isOpen ? (
    <aside
      className="block-editor-toc-panel"
      data-toc-panel="true"
      aria-label={panelTitle}
      style={{
        top: `${geometry.top}px`,
        right: `${geometry.right}px`,
        width: `${PANEL_WIDTH_PX}px`,
        maxHeight: geometry.maxHeight,
      }}
    >
      <header className="block-editor-toc-panel__header">
        <span className="block-editor-toc-panel__title">
          <ListTree size={14} aria-hidden="true" />
          <span>{panelTitle}</span>
        </span>
        <ControlHint content="收起目录">
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            className="block-editor-toc-panel__toggle"
            data-toc-toggle="true"
            aria-expanded="true"
            aria-label="收起目录"
            onClick={() => setUserOpen(false)}
          >
            <Minus size={14} aria-hidden="true" />
          </Button>
        </ControlHint>
      </header>
      <ScrollArea className="block-editor-toc-panel__scroll">
        <div className="block-editor-toc-panel__body">
          {topSections.length > 0 && (
            <>
              <div className="block-editor-toc-panel__sections">
                {topSections.map(renderSection)}
              </div>
              <Separator className="block-editor-toc-panel__separator" />
            </>
          )}
          <nav className="block-editor-toc-panel__nav" aria-label="文档目录">
            {headings.length === 0 ? (
              <div className="block-editor-toc-panel__empty">暂无标题</div>
            ) : (
              headings.map(item => {
                const isActive = activeHeadingId === item.id;
                return (
                  <Button
                    key={item.id}
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="block-editor-toc-panel__item"
                    data-toc-heading-id={item.id}
                    data-toc-level={item.level}
                    data-active={isActive ? "true" : undefined}
                    aria-current={isActive ? "location" : undefined}
                    style={{ paddingLeft: `${10 + item.depth * 12}px` }}
                    onClick={() => scrollToHeading(item.id)}
                  >
                    <span className="block-editor-toc-panel__item-text">
                      {item.text || "未命名标题"}
                    </span>
                  </Button>
                );
              })
            )}
          </nav>
          {bottomSections.length > 0 && (
            <>
              <Separator className="block-editor-toc-panel__separator" />
              <div className="block-editor-toc-panel__sections">
                {bottomSections.map(renderSection)}
              </div>
            </>
          )}
        </div>
      </ScrollArea>
    </aside>
  ) : (
    <div
      className="block-editor-toc-pill-host"
      style={{ top: `${geometry.top}px`, right: `${geometry.right}px` }}
    >
      <ControlHint content="展开目录">
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="block-editor-toc-pill"
          data-toc-toggle="true"
          aria-expanded="false"
          aria-label="展开目录"
          onClick={() => setUserOpen(true)}
        >
          <ListTree size={14} aria-hidden="true" />
          <span>{panelTitle}</span>
        </Button>
      </ControlHint>
    </div>
  );

  return createPortal(content, portalTarget);
}
