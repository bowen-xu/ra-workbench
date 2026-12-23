import { useCallback, useEffect, useRef, useState } from "react";

export interface UseLazyVisibleActivationOptions {
  readonly enabled?: boolean;
  readonly rootMargin?: string;
  /**
   * When `IntersectionObserver` is unavailable (e.g. SSR or minimal test DOM),
   * default to activating immediately so components degrade cleanly.
   */
  readonly immediateWhenUnsupported?: boolean;
}

export interface LazyVisibleActivation<T extends Element = HTMLElement> {
  readonly ref: (node: T | null) => void;
  readonly active: boolean;
  readonly activate: () => void;
}

interface SharedObserverPool {
  readonly observer: IntersectionObserver;
  readonly listeners: WeakMap<Element, Set<() => void>>;
}

const DEFAULT_ROOT_MARGIN = "120px";
const INITIAL_HAPPY_DOM_IO =
  typeof navigator !== "undefined" &&
  /HappyDOM/i.test(navigator.userAgent) &&
  typeof IntersectionObserver === "function"
    ? IntersectionObserver
    : undefined;

let lastObserverCtor: typeof IntersectionObserver | undefined;
const observerPools = new Map<string, SharedObserverPool>();

function hasWorkingIntersectionObserver(): boolean {
  return typeof IntersectionObserver === "function" && IntersectionObserver !== INITIAL_HAPPY_DOM_IO;
}

function getSharedObserverPool(rootMargin: string): SharedObserverPool | undefined {
  if (!hasWorkingIntersectionObserver()) {
    return undefined;
  }
  if (lastObserverCtor !== IntersectionObserver) {
    for (const pool of observerPools.values()) {
      pool.observer.disconnect();
    }
    observerPools.clear();
    lastObserverCtor = IntersectionObserver;
  }
  let pool = observerPools.get(rootMargin);
  if (!pool) {
    const listeners = new WeakMap<Element, Set<() => void>>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting && entry.intersectionRatio <= 0) {
            continue;
          }
          const callbacks = listeners.get(entry.target);
          if (!callbacks) {
            observer.unobserve(entry.target);
            continue;
          }
          listeners.delete(entry.target);
          observer.unobserve(entry.target);
          for (const callback of [...callbacks]) {
            callback();
          }
        }
      },
      { rootMargin },
    );
    pool = { observer, listeners };
    observerPools.set(rootMargin, pool);
  }
  return pool;
}

function subscribeElementVisibility(
  element: Element,
  rootMargin: string,
  onVisible: () => void,
): (() => void) | undefined {
  const pool = getSharedObserverPool(rootMargin);
  if (!pool) {
    return undefined;
  }
  let set = pool.listeners.get(element);
  if (!set) {
    set = new Set();
    pool.listeners.set(element, set);
    pool.observer.observe(element);
  }
  set.add(onVisible);
  return () => {
    const current = pool.listeners.get(element);
    if (!current) {
      return;
    }
    current.delete(onVisible);
    if (current.size === 0) {
      pool.listeners.delete(element);
      pool.observer.unobserve(element);
    }
  };
}

/**
 * Lazily activates an item once it enters the viewport (with a pre-warm margin)
 * or when manually triggered via `activate()` (e.g. hover/focus). Once activated,
 * it stays active permanently and detaches from the shared IntersectionObserver.
 */
export function useLazyVisibleActivation<T extends Element = HTMLElement>(
  options: UseLazyVisibleActivationOptions = {},
): LazyVisibleActivation<T> {
  const {
    enabled = true,
    rootMargin = DEFAULT_ROOT_MARGIN,
    immediateWhenUnsupported = true,
  } = options;
  const unsupportedFallback = !hasWorkingIntersectionObserver() && immediateWhenUnsupported;
  const [activated, setActivated] = useState<boolean>(() => enabled && unsupportedFallback);
  const [element, setElement] = useState<T | null>(null);
  const cleanupRef = useRef<(() => void) | undefined>(undefined);

  const active = enabled && (activated || unsupportedFallback);

  const activate = useCallback(() => {
    if (!enabled) {
      return;
    }
    cleanupRef.current?.();
    cleanupRef.current = undefined;
    setActivated(true);
  }, [enabled]);

  useEffect(() => {
    cleanupRef.current?.();
    cleanupRef.current = undefined;
    if (!enabled || activated) {
      return;
    }
    if (!hasWorkingIntersectionObserver()) {
      if (immediateWhenUnsupported) {
        setActivated(true);
      }
      return;
    }
    if (!element) {
      return;
    }
    const unsubscribe = subscribeElementVisibility(element, rootMargin, () => {
      cleanupRef.current = undefined;
      setActivated(true);
    });
    cleanupRef.current = unsubscribe;
    return () => {
      unsubscribe?.();
      if (cleanupRef.current === unsubscribe) {
        cleanupRef.current = undefined;
      }
    };
  }, [enabled, activated, element, rootMargin, immediateWhenUnsupported]);

  return {
    ref: setElement,
    active,
    activate,
  };
}
