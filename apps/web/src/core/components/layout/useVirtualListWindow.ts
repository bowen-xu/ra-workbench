import { useCallback, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { listWindowBoundary, listWindowOffsets, listWindowRange } from "./listWindowGeometry";
import { isElementEffectivelyVisible } from "./useVisibleLayoutMeasurement";

export const DEFAULT_VIRTUAL_LIST_INITIAL_COUNT = 50;

export interface VirtualListWindowRow<T> {
  readonly index: number;
  readonly item: T;
  readonly gap: number;
}

export interface ScrollToVirtualListItemOptions {
  readonly align?: "nearest" | "start" | "center";
}

export interface VirtualListVerticalSpanRange {
  readonly first: number;
  readonly end: number;
}

export interface UseVirtualListWindowOptions<T, E extends HTMLElement = HTMLDivElement> {
  readonly items: readonly T[];
  readonly scrollRef: RefObject<HTMLElement | null>;
  readonly getItemId: (item: T) => string;
  readonly estimateHeight: number | ((item: T) => number);
  readonly getVariantKey?: (item: T) => string;
  /** Optional dependency token that changes when item heights/variants may change without replacing `items`. */
  readonly variantToken?: unknown;
  readonly enabled?: boolean;
  readonly initialCount?: number;
  readonly rowSelector?: string;
  readonly getRowElementId?: (element: HTMLElement) => string | undefined;
  readonly stickyHeaderSelector?: string;
  readonly getHeaderHeight?: (scrollEl: HTMLElement, bodyEl: E | null) => number;
  /**
   * How to compute the vertical scroll offset relative to `bodyRef`.
   * - `"scrollTop"` (default): reads `scrollEl.scrollTop` directly (zero extra rect queries).
   * - `"rect"`: computes `paneBounds.top + headerHeight - bodyBounds.top` when siblings precede the list body inside the scroll container.
   */
  readonly scrollOffsetMode?: "scrollTop" | "rect";
  readonly pinnedIds?: readonly (string | undefined)[];
  readonly observeAriaExpanded?: boolean;
}

export interface VirtualListWindowResult<T, E extends HTMLElement = HTMLDivElement> {
  readonly bodyRef: RefObject<E | null>;
  readonly rows: readonly VirtualListWindowRow<T>[];
  readonly bottomHeight: number;
  readonly totalHeight: number;
  readonly scrollToItem: (itemId: string, options?: ScrollToVirtualListItemOptions) => void;
  readonly measureRow: (itemId: string, element: HTMLElement | null) => void;
  readonly getRangeForVerticalSpan: (top: number, bottom: number) => VirtualListVerticalSpanRange;
}

interface MeasuredRowSize {
  readonly variantKey: string;
  readonly height: number;
}

interface WindowRangeState {
  readonly first: number;
  readonly end: number;
  readonly pinnedDomIndices: readonly number[];
}

function sameNumberArray(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Shared variable-height virtual list window with zero-reflow visibility gating,
 * ResizeObserver hot-resume protection, focus/aria-expanded retention, and
 * headless `clientHeight === 0` fallback scrolling.
 */
export function useVirtualListWindow<T, E extends HTMLElement = HTMLDivElement>(
  options: UseVirtualListWindowOptions<T, E>,
): VirtualListWindowResult<T, E> {
  const {
    items,
    scrollRef,
    getItemId,
    estimateHeight,
    getVariantKey,
    variantToken,
    enabled = true,
    initialCount = DEFAULT_VIRTUAL_LIST_INITIAL_COUNT,
    rowSelector,
    getRowElementId,
    stickyHeaderSelector,
    getHeaderHeight,
    scrollOffsetMode = "scrollTop",
    pinnedIds,
    observeAriaExpanded = true,
  } = options;

  const bodyRef = useRef<E>(null);
  const measuredSizesRef = useRef(new Map<string, MeasuredRowSize>());
  const [range, setRange] = useState<WindowRangeState>(() => ({
    first: 0,
    end: initialCount,
    pinnedDomIndices: [],
  }));
  const [measurementVersion, setMeasurementVersion] = useState(0);
  const rangeRef = useRef(range);
  rangeRef.current = range;
  const pendingScrollRef = useRef<{
    readonly itemId: string;
    readonly align: "nearest" | "start" | "center";
  } | undefined>(undefined);
  const lastMeasuredWidthRef = useRef(0);
  const measuredVisibleElRef = useRef<HTMLElement | null>(null);
  const lastObservedViewportRef = useRef<{ readonly width: number; readonly height: number } | undefined>(undefined);
  const lastMeasuredStateRef = useRef<{
    readonly items: readonly T[];
    readonly variantToken: unknown;
    readonly first: number;
    readonly end: number;
    readonly measurementVersion: number;
  } | undefined>(undefined);

  const callbacksRef = useRef({
    getItemId,
    estimateHeight,
    getVariantKey,
    rowSelector,
    getRowElementId,
    stickyHeaderSelector,
    getHeaderHeight,
    scrollOffsetMode,
    observeAriaExpanded,
    initialCount,
  });
  callbacksRef.current = {
    getItemId,
    estimateHeight,
    getVariantKey,
    rowSelector,
    getRowElementId,
    stickyHeaderSelector,
    getHeaderHeight,
    scrollOffsetMode,
    observeAriaExpanded,
    initialCount,
  };

  const resolveEstimatedHeight = (item: T): number => (
    typeof callbacksRef.current.estimateHeight === "function"
      ? callbacksRef.current.estimateHeight(item)
      : callbacksRef.current.estimateHeight
  );

  const resolveVariantKey = (item: T): string => (
    callbacksRef.current.getVariantKey ? callbacksRef.current.getVariantKey(item) : ""
  );

  const offsets = useMemo(() => {
    const ids = new Array<string>(items.length);
    const sizeOverrides = new Map<string, number>();
    const measured = measuredSizesRef.current;
    const baseEstimate = typeof estimateHeight === "number" ? estimateHeight : 40;

    for (let i = 0; i < items.length; i += 1) {
      const item = items[i]!;
      const id = getItemId(item);
      ids[i] = id;
      const variantKey = getVariantKey ? getVariantKey(item) : "";
      const cached = measured.get(id);
      if (cached !== undefined && cached.variantKey === variantKey) {
        sizeOverrides.set(id, cached.height);
      } else if (typeof estimateHeight === "function") {
        sizeOverrides.set(id, estimateHeight(item));
      }
    }

    return listWindowOffsets(ids, sizeOverrides, baseEstimate);
  }, [items, variantToken, estimateHeight, getItemId, getVariantKey, measurementVersion]);

  const latestRef = useRef({ items, offsets, variantToken, enabled });
  latestRef.current = { items, offsets, variantToken, enabled };

  const resolveHeaderHeight = useCallback((scrollEl: HTMLElement): number => {
    const bodyEl = bodyRef.current;
    const { getHeaderHeight: customHeaderHeight, stickyHeaderSelector: selector } = callbacksRef.current;
    if (customHeaderHeight) {
      const height = customHeaderHeight(scrollEl, bodyEl);
      return height > 0 && height < scrollEl.clientHeight ? height : 0;
    }
    if (!selector) return 0;
    const headerEl = scrollEl.querySelector<HTMLElement>(selector);
    if (!headerEl) return 0;
    const height = headerEl.offsetHeight || headerEl.getBoundingClientRect().height || 0;
    return height > 0 && height < scrollEl.clientHeight ? height : 0;
  }, []);

  const resolveDomPinnedIndices = useCallback((
    currentItems: readonly T[],
    first: number,
    end: number,
    activeElementOverride?: Element | null,
  ): readonly number[] => {
    const bodyEl = bodyRef.current;
    const { rowSelector: selector, getRowElementId: readRowId, observeAriaExpanded: trackExpanded } = callbacksRef.current;
    if (!bodyEl || !selector || !readRowId) return [];

    const pinnedIdsFound = new Set<string>();
    const recordElement = (control: Element | null | undefined) => {
      if (!(control instanceof HTMLElement) || !bodyEl.contains(control)) return;
      const row = control.closest<HTMLElement>(selector);
      if (!row || !bodyEl.contains(row)) return;
      const id = readRowId(row);
      if (id) pinnedIdsFound.add(id);
    };

    const activeEl = activeElementOverride !== undefined
      ? activeElementOverride
      : bodyEl.ownerDocument.activeElement;
    recordElement(activeEl);

    if (activeElementOverride === undefined) {
      for (const focused of bodyEl.querySelectorAll<HTMLElement>(":focus")) {
        recordElement(focused);
      }
    }
    if (trackExpanded) {
      for (const expanded of bodyEl.querySelectorAll<HTMLElement>('[aria-expanded="true"]')) {
        recordElement(expanded);
      }
    }

    if (pinnedIdsFound.size === 0) return [];
    const readId = callbacksRef.current.getItemId;
    const indices: number[] = [];
    for (let i = 0; i < currentItems.length; i += 1) {
      if (i >= first && i < end) continue;
      if (pinnedIdsFound.has(readId(currentItems[i]!))) {
        indices.push(i);
      }
    }
    return indices;
  }, []);

  const updateWindow = useCallback((activeElementOverride?: Element | null) => {
    const { items: currentItems, offsets: currentOffsets, enabled: isEnabled } = latestRef.current;
    if (!isEnabled) return;
    const scrollEl = scrollRef.current;
    if (!scrollEl || !isElementEffectivelyVisible(scrollEl)) return;

    const clientHeight = scrollEl.clientHeight;
    if (clientHeight <= 0) return;

    measuredVisibleElRef.current = scrollEl;
    lastObservedViewportRef.current = { width: scrollEl.clientWidth, height: clientHeight };

    const headerHeight = resolveHeaderHeight(scrollEl);
    const viewportHeight = Math.max(1, clientHeight - headerHeight);
    let scrollTop: number;
    if (callbacksRef.current.scrollOffsetMode === "rect" && bodyRef.current) {
      const paneBounds = scrollEl.getBoundingClientRect();
      const bodyBounds = bodyRef.current.getBoundingClientRect();
      scrollTop = paneBounds.top + headerHeight - bodyBounds.top;
    } else {
      const total = currentOffsets[currentOffsets.length - 1] ?? 0;
      const maxScrollTop = Math.max(0, total - viewportHeight);
      scrollTop = Math.max(0, Math.min(scrollEl.scrollTop, maxScrollTop));
    }

    const { first, end } = currentItems.length === 0
      ? { first: 0, end: 0 }
      : listWindowRange(currentOffsets, scrollTop, viewportHeight);

    const pinnedDomIndices = resolveDomPinnedIndices(currentItems, first, end, activeElementOverride);

    setRange((previous) => (
      previous.first === first
      && previous.end === end
      && sameNumberArray(previous.pinnedDomIndices, pinnedDomIndices)
        ? previous
        : { first, end, pinnedDomIndices }
    ));
  }, [resolveDomPinnedIndices, resolveHeaderHeight, scrollRef]);

  const scrollToItem = useCallback((
    itemId: string,
    scrollOptions?: ScrollToVirtualListItemOptions,
  ) => {
    const align = scrollOptions?.align ?? "nearest";
    const { items: currentItems, offsets: currentOffsets, enabled: isEnabled } = latestRef.current;
    const readId = callbacksRef.current.getItemId;
    const index = currentItems.findIndex((item) => readId(item) === itemId);
    if (index < 0) return;

    const scrollEl = scrollRef.current;
    if (!isEnabled || !scrollEl || !isElementEffectivelyVisible(scrollEl)) {
      pendingScrollRef.current = { itemId, align };
      return;
    }

    const itemTop = currentOffsets[index]!;
    const itemBottom = currentOffsets[index + 1]!;
    const total = currentOffsets[currentOffsets.length - 1] ?? 0;
    const clientHeight = scrollEl.clientHeight;

    if (clientHeight <= 0) {
      const count = callbacksRef.current.initialCount;
      const sampleItem = currentItems[index]!;
      const fallbackRowHeight = Math.max(1, resolveEstimatedHeight(sampleItem));
      const fallbackViewport = count * fallbackRowHeight;
      const maxScrollTop = Math.max(0, total - fallbackViewport);
      let nextTop = scrollEl.scrollTop;
      if (align === "start") {
        nextTop = itemTop;
      } else if (align === "center") {
        nextTop = itemTop - (fallbackViewport - (itemBottom - itemTop)) / 2;
      } else if (itemTop < nextTop) {
        nextTop = itemTop;
      } else if (itemBottom > nextTop + fallbackViewport) {
        nextTop = itemBottom - fallbackViewport;
      }
      scrollEl.scrollTop = Math.max(0, Math.min(nextTop, maxScrollTop));

      const half = Math.floor(count / 2);
      const first = Math.max(0, Math.min(index - half, Math.max(0, currentItems.length - count)));
      const end = Math.min(currentItems.length, first + count);
      setRange((previous) => (
        previous.first === first && previous.end === end
          ? previous
          : { ...previous, first, end }
      ));
      return;
    }

    const headerHeight = resolveHeaderHeight(scrollEl);
    const viewportHeight = Math.max(1, clientHeight - headerHeight);
    const maxScrollTop = Math.max(0, total - viewportHeight);
    let nextTop = scrollEl.scrollTop;

    if (align === "start") {
      nextTop = itemTop;
    } else if (align === "center") {
      nextTop = itemTop - (viewportHeight - (itemBottom - itemTop)) / 2;
    } else if (itemTop < nextTop) {
      nextTop = itemTop;
    } else if (itemBottom > nextTop + viewportHeight) {
      nextTop = itemBottom - viewportHeight;
    }

    nextTop = Math.max(0, Math.min(nextTop, maxScrollTop));
    if (scrollEl.scrollTop !== nextTop) {
      scrollEl.scrollTop = nextTop;
    }
    updateWindow();
  }, [resolveHeaderHeight, scrollRef, updateWindow]);

  const scrollToItemRef = useRef(scrollToItem);
  scrollToItemRef.current = scrollToItem;

  const measureRow = useCallback((itemId: string, element: HTMLElement | null) => {
    if (!element || !latestRef.current.enabled) return;
    if (!isElementEffectivelyVisible(element)) return;
    const readId = callbacksRef.current.getItemId;
    const item = latestRef.current.items.find((candidate) => readId(candidate) === itemId);
    if (!item) return;
    const variantKey = resolveVariantKey(item);
    const height = element.getBoundingClientRect().height;
    if (height <= 0) return;
    const cached = measuredSizesRef.current.get(itemId);
    if (cached === undefined || cached.variantKey !== variantKey || Math.abs(cached.height - height) > 0.5) {
      measuredSizesRef.current.set(itemId, { variantKey, height });
      setMeasurementVersion((v) => v + 1);
    }
  }, []);

  const getRangeForVerticalSpan = useCallback((top: number, bottom: number): VirtualListVerticalSpanRange => {
    const currentOffsets = latestRef.current.offsets;
    const count = currentOffsets.length - 1;
    if (count <= 0) return { first: 0, end: 0 };
    const spanTop = Math.min(top, bottom);
    const spanBottom = Math.max(top, bottom);
    const total = currentOffsets[count] ?? 0;
    if (spanBottom <= 0 || spanTop >= total) return { first: 0, end: 0 };
    const first = Math.max(0, listWindowBoundary(currentOffsets, spanTop, true) - 1);
    const end = Math.min(count, listWindowBoundary(currentOffsets, spanBottom, false));
    return { first, end };
  }, []);

  useLayoutEffect(() => {
    if (!enabled) return;
    const scrollEl = scrollRef.current;
    if (!scrollEl) return;

    let frame: number | undefined;
    const schedule = () => {
      if (frame !== undefined) return;
      frame = requestAnimationFrame(() => {
        frame = undefined;
        updateWindow();
      });
    };

    const handleFocusChange = (event: FocusEvent) => {
      const bodyEl = bodyRef.current;
      if (!bodyEl) return;
      const nextEl = event.type === "focusout"
        ? (event.relatedTarget instanceof Element ? event.relatedTarget : null)
        : (event.target instanceof Element ? event.target : bodyEl.ownerDocument.activeElement);
      const hadPinned = rangeRef.current.pinnedDomIndices.length > 0;
      if (hadPinned) {
        updateWindow(nextEl);
      } else {
        schedule();
      }
    };

    const resize = typeof ResizeObserver === "undefined"
      ? undefined
      : new ResizeObserver((entries) => {
          if (!latestRef.current.enabled || !isElementEffectivelyVisible(scrollEl)) return;
          const entry = entries[entries.length - 1];
          const width = entry?.contentRect.width ?? 0;
          const height = entry?.contentRect.height ?? 0;
          if (height <= 0) return;
          const prevViewport = lastObservedViewportRef.current;
          const sameViewport = prevViewport !== undefined
            && Math.abs(prevViewport.width - width) <= 0.5
            && Math.abs(prevViewport.height - height) <= 0.5;
          if (sameViewport && measuredVisibleElRef.current === scrollEl) {
            return;
          }
          const firstReveal = measuredVisibleElRef.current !== scrollEl;
          const widthChanged = lastMeasuredWidthRef.current > 0
            && width > 0
            && Math.abs(lastMeasuredWidthRef.current - width) > 0.5;
          lastObservedViewportRef.current = { width, height };
          if (firstReveal || widthChanged) {
            lastMeasuredStateRef.current = undefined;
            setMeasurementVersion((v) => v + 1);
          }
          schedule();
        });
    resize?.observe(scrollEl);

    let mutation: MutationObserver | undefined;
    if (observeAriaExpanded && bodyRef.current && typeof MutationObserver !== "undefined") {
      mutation = new MutationObserver(schedule);
      mutation.observe(bodyRef.current, {
        attributes: true,
        subtree: true,
        attributeFilter: ["aria-expanded"],
      });
    }

    scrollEl.addEventListener("scroll", schedule, { passive: true });
    scrollEl.addEventListener("focusin", handleFocusChange);
    scrollEl.addEventListener("focusout", handleFocusChange);
    window.addEventListener("resize", schedule);

    const pending = pendingScrollRef.current;
    if (pending !== undefined) {
      if (isElementEffectivelyVisible(scrollEl) && scrollEl.clientHeight > 0) {
        pendingScrollRef.current = undefined;
        scrollToItemRef.current(pending.itemId, { align: pending.align });
      }
    } else {
      const prevMeasured = lastMeasuredStateRef.current;
      const current = latestRef.current;
      const canDeferHotResume = resize !== undefined
        && measuredVisibleElRef.current === scrollEl
        && prevMeasured !== undefined
        && prevMeasured.items === current.items
        && Object.is(prevMeasured.variantToken, current.variantToken);
      if (!canDeferHotResume) {
        updateWindow();
      }
    }

    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      resize?.disconnect();
      mutation?.disconnect();
      scrollEl.removeEventListener("scroll", schedule);
      scrollEl.removeEventListener("focusin", handleFocusChange);
      scrollEl.removeEventListener("focusout", handleFocusChange);
      window.removeEventListener("resize", schedule);
    };
  }, [enabled, observeAriaExpanded, scrollRef, updateWindow]);

  useLayoutEffect(() => {
    const readId = callbacksRef.current.getItemId;
    const valid = new Set(items.map((item) => readId(item)));
    for (const id of measuredSizesRef.current.keys()) {
      if (!valid.has(id)) measuredSizesRef.current.delete(id);
    }
  }, [items]);

  useLayoutEffect(() => {
    if (!enabled) return;
    const scrollEl = scrollRef.current;
    const bodyEl = bodyRef.current;
    if (!scrollEl || !bodyEl) return;

    const prevMeasured = lastMeasuredStateRef.current;
    if (
      typeof ResizeObserver !== "undefined"
      && measuredVisibleElRef.current === scrollEl
      && prevMeasured !== undefined
      && prevMeasured.items === items
      && Object.is(prevMeasured.variantToken, variantToken)
      && prevMeasured.first === range.first
      && prevMeasured.end === range.end
      && prevMeasured.measurementVersion === measurementVersion
    ) {
      return;
    }

    if (!isElementEffectivelyVisible(scrollEl)) return;
    const clientHeight = scrollEl.clientHeight;
    if (clientHeight <= 0) return;

    measuredVisibleElRef.current = scrollEl;
    const clientWidth = scrollEl.clientWidth;
    lastObservedViewportRef.current = { width: clientWidth, height: clientHeight };
    const widthChanged = clientWidth > 0 && clientWidth !== lastMeasuredWidthRef.current;

    const { rowSelector: selector, getRowElementId: readRowId, getItemId: readId } = callbacksRef.current;
    let changed = false;

    if (selector && readRowId) {
      const itemById = new Map<string, T>();
      for (const item of items) {
        itemById.set(readId(item), item);
      }
      for (const row of bodyEl.querySelectorAll<HTMLElement>(selector)) {
        const id = readRowId(row);
        if (!id) continue;
        const item = itemById.get(id);
        if (!item) continue;
        const variantKey = resolveVariantKey(item);
        const cached = measuredSizesRef.current.get(id);
        if (!widthChanged && cached !== undefined && cached.variantKey === variantKey) continue;
        const height = row.getBoundingClientRect().height;
        if (height > 0 && (cached === undefined || cached.variantKey !== variantKey || Math.abs(cached.height - height) > 0.5)) {
          measuredSizesRef.current.set(id, { variantKey, height });
          changed = true;
        }
      }
    }

    if (clientWidth > 0) {
      lastMeasuredWidthRef.current = clientWidth;
    }

    lastMeasuredStateRef.current = {
      items,
      variantToken,
      first: range.first,
      end: range.end,
      measurementVersion,
    };

    if (changed) {
      setMeasurementVersion((v) => v + 1);
    } else {
      updateWindow();
    }
  }, [enabled, items, variantToken, range.first, range.end, measurementVersion, scrollRef, updateWindow]);

  // If the list mounted while hidden (e.g. inside a hidden RetainedSurface with
  // default enabled=true) and becomes visible on a later render whose own props
  // did not change, trigger the deferred first measurement once (only when the
  // viewport has a real non-zero height so headless clientHeight === 0 never loops).
  useLayoutEffect(() => {
    if (!enabled) return;
    const scrollEl = scrollRef.current;
    if (!scrollEl || measuredVisibleElRef.current === scrollEl) return;
    if (!isElementEffectivelyVisible(scrollEl)) return;
    if (scrollEl.clientHeight <= 0) return;
    measuredVisibleElRef.current = scrollEl;
    setMeasurementVersion((v) => v + 1);
  });

  const projection = useMemo(() => {
    if (items.length === 0) {
      return {
        rows: [] as readonly VirtualListWindowRow<T>[],
        bottomHeight: 0,
        totalHeight: 0,
      };
    }

    let first = range.first;
    let end = Math.min(items.length, range.end);
    if (first >= items.length) {
      first = Math.max(0, items.length - initialCount);
      end = items.length;
    }

    const indexSet = new Set<number>();
    for (let i = first; i < end; i += 1) {
      indexSet.add(i);
    }
    for (const pinnedIndex of range.pinnedDomIndices) {
      if (pinnedIndex >= 0 && pinnedIndex < items.length) {
        indexSet.add(pinnedIndex);
      }
    }

    if (pinnedIds && pinnedIds.length > 0) {
      const pinnedLookup = new Set<string>();
      for (const id of pinnedIds) {
        if (id) pinnedLookup.add(id);
      }
      if (pinnedLookup.size > 0) {
        for (let i = 0; i < items.length; i += 1) {
          if (pinnedLookup.has(getItemId(items[i]!))) {
            indexSet.add(i);
          }
        }
      }
    }

    const indices = [...indexSet].sort((a, b) => a - b);
    const rows: VirtualListWindowRow<T>[] = [];
    let previousEnd = 0;
    for (const index of indices) {
      rows.push({
        index,
        item: items[index]!,
        gap: offsets[index]! - previousEnd,
      });
      previousEnd = offsets[index + 1]!;
    }
    const totalHeight = offsets[offsets.length - 1] ?? 0;
    return {
      rows,
      bottomHeight: Math.max(0, totalHeight - previousEnd),
      totalHeight,
    };
  }, [items, range, offsets, initialCount, pinnedIds, getItemId]);

  return {
    bodyRef,
    ...projection,
    scrollToItem,
    measureRow,
    getRangeForVerticalSpan,
  };
}
