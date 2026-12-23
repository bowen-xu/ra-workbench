import { useLayoutEffect, useRef } from "react";

/** Hidden retained hosts have no layout box; that is not a new user layout. */
export function visibleLayoutRect(element: HTMLElement | null): DOMRect | undefined {
  if (!element) return undefined;
  const bounds = element.getBoundingClientRect();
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
  const run = useRef(() => {
    if (!current.current.enabled) return;
    const element = current.current.target();
    const bounds = visibleLayoutRect(element);
    if (element && bounds) {
      measuredElement.current = element;
      current.current.measure(element, bounds);
    }
  }).current;

  useLayoutEffect(() => {
    current.current = { target, measure, enabled };
    const element = (enabled ? target() : null) ?? undefined;
    if (!element) {
      observed.current?.observer?.disconnect();
      observed.current = undefined;
      return;
    }
    const ownerChanged = observed.current?.element !== element;
    if (ownerChanged) {
      observed.current?.observer?.disconnect();
      observed.current = undefined;
      const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(run);
      observer?.observe(element);
      observed.current = { element, observer };
    }
    // When ResizeObserver is supported, only perform an initial synchronous
    // measurement for a brand-new element that has never been measured yet.
    // Re-enabling or revealing a retained element relies on ResizeObserver's
    // post-layout (pre-paint) delivery with zero forced synchronous reflow.
    if (!observed.current?.observer || measuredElement.current !== element) {
      run();
    }
  });

  useLayoutEffect(() => {
    let mounted = true;
    window.addEventListener("resize", run);
    void document.fonts?.ready.then(() => { if (mounted) run(); });
    return () => {
      mounted = false;
      window.removeEventListener("resize", run);
      observed.current?.observer?.disconnect();
      observed.current = undefined;
    };
  }, [run]);
}
