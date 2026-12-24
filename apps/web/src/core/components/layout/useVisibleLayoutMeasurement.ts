import { useLayoutEffect, useRef } from "react";

interface MeasuredBoxSize {
  readonly element: HTMLElement;
  readonly width: number;
  readonly height: number;
}

interface ObservedEntrySize {
  readonly element: HTMLElement;
  readonly kind: "border" | "content";
  readonly width: number;
  readonly height: number;
}

function sameSize(
  a: { readonly width: number; readonly height: number },
  b: { readonly width: number; readonly height: number },
): boolean {
  return Math.abs(a.width - b.width) <= 0.5 && Math.abs(a.height - b.height) <= 0.5;
}

function readResizeEntrySize(
  element: HTMLElement,
  entries: readonly ResizeObserverEntry[] | undefined,
): ObservedEntrySize | undefined {
  if (!entries || entries.length === 0) return undefined;
  const entry = entries[entries.length - 1];
  if (!entry) return undefined;
  const rawBorder = entry.borderBoxSize;
  const borderBox = Array.isArray(rawBorder) ? rawBorder[0] : undefined;
  if (borderBox && (borderBox.inlineSize > 0 || borderBox.blockSize > 0)) {
    return {
      element,
      kind: "border",
      width: borderBox.inlineSize,
      height: borderBox.blockSize,
    };
  }
  const rect = entry.contentRect;
  if (rect && (rect.width > 0 || rect.height > 0)) {
    return {
      element,
      kind: "content",
      width: rect.width,
      height: rect.height,
    };
  }
  return undefined;
}

/**
 * Zero-reflow visibility gate for retained surfaces.
 *
 * Checks DOM connectivity and `[hidden]` / `[inert]` ancestors before any
 * layout query so `content-visibility: hidden` subtrees are never unlocked by
 * `getBoundingClientRect()` or `clientHeight`.
 */
export function isElementEffectivelyVisible(element: HTMLElement | null): boolean {
  if (!element || !element.isConnected) return false;
  if (element.closest("[hidden], [inert]") !== null) return false;
  const inlineStyle = element.style;
  if (inlineStyle) {
    if (inlineStyle.display === "none" || inlineStyle.visibility === "hidden") return false;
    if ((inlineStyle as CSSStyleDeclaration & { contentVisibility?: string }).contentVisibility === "hidden") {
      return false;
    }
  }
  if (typeof element.checkVisibility === "function") {
    try {
      if (!element.checkVisibility({ contentVisibilityAuto: true, visibilityProperty: true })) {
        return false;
      }
    } catch {
      // Minimal DOM shims may reject option bags on checkVisibility; fall back
      // to the attribute/inline checks above without forcing layout.
    }
  }
  return true;
}

/** Hidden retained hosts have no layout box; that is not a new user layout. */
export function visibleLayoutRect(element: HTMLElement | null): DOMRect | undefined {
  if (!isElementEffectivelyVisible(element)) return undefined;
  const bounds = element!.getBoundingClientRect();
  return bounds.width > 0 && bounds.height > 0 ? bounds : undefined;
}

export interface VisibleLayoutMeasurementOptions {
  readonly enabled?: boolean;
}

/**
 * Keep valid measurements while hidden, and measure every committed reveal
 * before paint. ResizeObserver alone can leave the previous geometry on reveal.
 * The resolver also handles retained hosts whose measured DOM owner changes.
 */
export function useVisibleLayoutMeasurement<T extends HTMLElement>(
  target: () => T | null,
  measure: (element: T, bounds: DOMRect) => void,
  options?: VisibleLayoutMeasurementOptions,
): void {
  const enabled = options?.enabled !== false;
  const current = useRef({ target, measure, enabled });
  const observed = useRef<{ element: T; observer: ResizeObserver | undefined } | undefined>(undefined);
  const measuredElement = useRef<T | undefined>(undefined);
  const lastMeasuredRect = useRef<MeasuredBoxSize | undefined>(undefined);
  const lastEntrySize = useRef<ObservedEntrySize | undefined>(undefined);
  const pendingFontsRefresh = useRef(false);
  const pendingDisabledResize = useRef(false);

  const run = useRef(() => {
    if (!current.current.enabled) return;
    const element = current.current.target();
    const bounds = visibleLayoutRect(element);
    if (element && bounds) {
      measuredElement.current = element;
      lastMeasuredRect.current = { element, width: bounds.width, height: bounds.height };
      pendingFontsRefresh.current = false;
      pendingDisabledResize.current = false;
      current.current.measure(element, bounds);
    }
  }).current;

  const handleResizeEntries = useRef((entries?: readonly ResizeObserverEntry[]) => {
    const element = current.current.target();
    if (!element) return;
    const visible = isElementEffectivelyVisible(element);
    if (!current.current.enabled || !visible) {
      if (visible) {
        const nextEntry = readResizeEntrySize(element, entries);
        const prevEntry = lastEntrySize.current;
        const prevRect = lastMeasuredRect.current;
        if (
          !nextEntry
          || (prevEntry?.element === element && prevEntry.kind === nextEntry.kind && !sameSize(prevEntry, nextEntry))
          || (nextEntry.kind === "border" && prevRect?.element === element && !sameSize(prevRect, nextEntry))
        ) {
          pendingDisabledResize.current = true;
        }
      } else {
        pendingDisabledResize.current = true;
      }
      return;
    }

    const nextEntry = readResizeEntrySize(element, entries);
    if (nextEntry) {
      const prevEntry = lastEntrySize.current;
      const prevRect = lastMeasuredRect.current;
      const unchangedByEntry = prevEntry !== undefined
        && prevEntry.element === element
        && prevEntry.kind === nextEntry.kind
        && sameSize(prevEntry, nextEntry);
      const unchangedByRect = nextEntry.kind === "border"
        && prevRect !== undefined
        && prevRect.element === element
        && sameSize(prevRect, nextEntry);
      lastEntrySize.current = nextEntry;
      if (unchangedByEntry || unchangedByRect) {
        pendingDisabledResize.current = false;
        return;
      }
    }
    run();
  }).current;

  useLayoutEffect(() => {
    current.current = { target, measure, enabled };
    const resolved = target() ?? undefined;
    if (!resolved) {
      observed.current?.observer?.disconnect();
      observed.current = undefined;
      return;
    }

    // If the DOM owner changed while disabled, release the stale observer
    // immediately and wait until enabled before attaching a new one.
    if (observed.current && observed.current.element !== resolved) {
      observed.current.observer?.disconnect();
      observed.current = undefined;
      if (lastMeasuredRect.current?.element !== resolved) {
        lastMeasuredRect.current = undefined;
      }
      if (lastEntrySize.current?.element !== resolved) {
        lastEntrySize.current = undefined;
      }
    }

    if (!enabled) {
      // Keep an existing ResizeObserver attached to the same retained element
      // across enabled: true -> false -> true so re-enabling does not recreate
      // the observer and force an unconditional initial measurement/reflow.
      return;
    }

    const ownerChanged = observed.current?.element !== resolved;
    if (ownerChanged) {
      const observer = typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver((entries) => handleResizeEntries(entries));
      observer?.observe(resolved);
      observed.current = { element: resolved, observer };
    }

    const needsInitialOrFallback = !observed.current?.observer
      || measuredElement.current !== resolved
      || pendingFontsRefresh.current
      || pendingDisabledResize.current;
    if (needsInitialOrFallback) {
      run();
    }
  });

  useLayoutEffect(() => {
    let mounted = true;
    const onWindowResize = () => {
      const element = current.current.target();
      if (!current.current.enabled || !isElementEffectivelyVisible(element)) {
        pendingDisabledResize.current = true;
        return;
      }
      run();
    };
    window.addEventListener("resize", onWindowResize);
    void document.fonts?.ready.then(() => {
      if (!mounted) return;
      const element = current.current.target();
      if (!current.current.enabled || !isElementEffectivelyVisible(element)) {
        pendingFontsRefresh.current = true;
        return;
      }
      run();
    });
    return () => {
      mounted = false;
      window.removeEventListener("resize", onWindowResize);
      observed.current?.observer?.disconnect();
      observed.current = undefined;
    };
  }, [run]);
}
