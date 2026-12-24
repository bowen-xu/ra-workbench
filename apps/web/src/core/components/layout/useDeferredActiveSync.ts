import { useCallback, useEffect, useRef } from "react";

export type DeferredActiveSyncReason = "mount" | "key" | "revision" | "event" | "manual";

export interface DeferredActiveSyncContext<TEvent = void> {
  readonly signal: AbortSignal;
  /** Coalesced subscription/manual events received since the previous sync started. */
  readonly events: readonly TEvent[];
  /** Why this sync cycle was scheduled. */
  readonly reason: DeferredActiveSyncReason;
}

export interface UseDeferredActiveSyncOptions<TEvent = void> {
  /** Whether the owning surface is currently active/visible. */
  readonly active: boolean;
  /** Optional identity key; changing it marks dirty and aborts stale in-flight work. */
  readonly key?: unknown;
  /** Optional external revision counter/token (e.g. from useSyncExternalStore). */
  readonly revision?: unknown;
  /** Whether initial mount marks dirty immediately (default: true). */
  readonly syncOnMount?: boolean;
  /**
   * Optional push invalidation subscription (sync or async disposer).
   * Calling `invalidate(event)` coalesces while inactive and runs once active.
   */
  readonly subscribe?: (
    invalidate: (event?: TEvent) => void,
  ) => void | (() => void) | Promise<void | (() => void)>;
  /** Optional relevance filter evaluated before marking dirty on revision/event invalidations. */
  readonly isRelevant?: (event: TEvent | undefined) => boolean;
  /** Sync handler executed while active. Returning a Promise serializes overlapping invalidations. */
  readonly sync: (context: DeferredActiveSyncContext<TEvent>) => void | Promise<void>;
  /** Optional error handler for non-aborted sync failures. */
  readonly onError?: (reason: unknown) => void;
  /** Disables syncing and subscriptions when false (default: true). */
  readonly enabled?: boolean;
}

export interface DeferredActiveSyncResult<TEvent = void> {
  /** Mark dirty and trigger a sync immediately if active. */
  readonly invalidate: (event?: TEvent) => void;
  /** Clear pending dirty state and queued events without syncing. */
  readonly clearDirty: () => void;
}

/**
 * Coalesces invalidations (revisions, key changes, and push subscriptions) while
 * a retained surface is hidden, serializes in-flight async syncs, cancels work on
 * deactivation/key change via `AbortSignal`, and automatically re-dirties aborted
 * runs so the next activation catches up cleanly.
 */
export function useDeferredActiveSync<TEvent = void>(
  options: UseDeferredActiveSyncOptions<TEvent>,
): DeferredActiveSyncResult<TEvent> {
  const {
    active,
    key,
    revision,
    syncOnMount = true,
    subscribe,
    isRelevant,
    sync,
    onError,
    enabled = true,
  } = options;

  const latestRef = useRef({ active, enabled, isRelevant, sync, onError });
  latestRef.current = { active, enabled, isRelevant, sync, onError };

  const stateRef = useRef<{
    mounted: boolean;
    initialized: boolean;
    lastKey: unknown;
    lastRevision: unknown;
    dirty: boolean;
    reason: DeferredActiveSyncReason;
    pendingEvents: TEvent[];
    inFlight: boolean;
    runId: number;
    controller: AbortController | undefined;
    activeEvents: TEvent[];
    activeReason: DeferredActiveSyncReason;
  }>({
    mounted: false,
    initialized: false,
    lastKey: key,
    lastRevision: revision,
    dirty: syncOnMount,
    reason: "mount",
    pendingEvents: [],
    inFlight: false,
    runId: 0,
    controller: undefined,
    activeEvents: [],
    activeReason: "mount",
  });

  const abortInFlight = useCallback((reDirty: boolean) => {
    const state = stateRef.current;
    if (!state.inFlight && !state.controller) return;
    const controller = state.controller;
    state.controller = undefined;
    state.inFlight = false;
    state.runId += 1;
    if (reDirty) {
      state.dirty = true;
      if (state.activeEvents.length > 0) {
        state.pendingEvents = [...state.activeEvents, ...state.pendingEvents];
      }
      state.reason = state.activeReason;
    }
    state.activeEvents = [];
    controller?.abort();
  }, []);

  const flushRef = useRef<() => void>(() => {});
  flushRef.current = () => {
    const state = stateRef.current;
    const { active: isActive, enabled: isEnabled, sync: runSync, onError: handleError } = latestRef.current;
    if (!state.mounted || !isEnabled || !isActive || !state.dirty || state.inFlight) {
      return;
    }

    const events = state.pendingEvents;
    const reason = state.reason;
    state.dirty = false;
    state.pendingEvents = [];
    state.activeEvents = events;
    state.activeReason = reason;

    const controller = new AbortController();
    const runId = ++state.runId;
    state.controller = controller;
    state.inFlight = true;

    let result: void | Promise<void>;
    try {
      result = runSync({ signal: controller.signal, events, reason });
    } catch (error) {
      if (state.runId === runId) {
        state.inFlight = false;
        state.controller = undefined;
        state.activeEvents = [];
      }
      if (!controller.signal.aborted) {
        handleError?.(error);
      }
      return;
    }

    if (result && typeof (result as PromiseLike<void>).then === "function") {
      void Promise.resolve(result).then(
        () => {
          if (state.runId !== runId) return;
          state.inFlight = false;
          state.controller = undefined;
          state.activeEvents = [];
          if (state.dirty && latestRef.current.active && latestRef.current.enabled && state.mounted) {
            flushRef.current();
          }
        },
        (error: unknown) => {
          if (state.runId !== runId) return;
          state.inFlight = false;
          state.controller = undefined;
          state.activeEvents = [];
          if (!controller.signal.aborted) {
            handleError?.(error);
          }
          if (state.dirty && latestRef.current.active && latestRef.current.enabled && state.mounted) {
            flushRef.current();
          }
        },
      );
      return;
    }

    if (state.runId === runId) {
      state.inFlight = false;
      state.controller = undefined;
      state.activeEvents = [];
      if (state.dirty && latestRef.current.active && latestRef.current.enabled && state.mounted) {
        flushRef.current();
      }
    }
  };

  const markDirty = useCallback((reason: DeferredActiveSyncReason, event?: TEvent, checkRelevance = false) => {
    if (!latestRef.current.enabled) return;
    if (checkRelevance && latestRef.current.isRelevant && !latestRef.current.isRelevant(event)) {
      return;
    }
    const state = stateRef.current;
    state.dirty = true;
    state.reason = reason;
    if (event !== undefined) {
      state.pendingEvents.push(event);
    }
    if (latestRef.current.active && state.mounted) {
      flushRef.current();
    }
  }, []);

  const invalidate = useCallback((event?: TEvent) => {
    markDirty("manual", event, false);
  }, [markDirty]);

  const clearDirty = useCallback(() => {
    const state = stateRef.current;
    state.dirty = false;
    state.pendingEvents = [];
  }, []);

  useEffect(() => {
    stateRef.current.mounted = true;
    return () => {
      stateRef.current.mounted = false;
      abortInFlight(false);
    };
  }, [abortInFlight]);

  useEffect(() => {
    const state = stateRef.current;
    if (!enabled) {
      abortInFlight(true);
      return;
    }

    if (!state.initialized) {
      state.initialized = true;
      state.lastKey = key;
      state.lastRevision = revision;
      if (syncOnMount) {
        state.dirty = true;
        state.reason = "mount";
      }
    } else {
      const keyChanged = !Object.is(state.lastKey, key);
      const revisionChanged = !Object.is(state.lastRevision, revision);
      if (keyChanged) {
        state.lastKey = key;
        state.lastRevision = revision;
        // Key changed: cancel work for the old key without preserving its old events.
        abortInFlight(false);
        state.pendingEvents = [];
        state.dirty = true;
        state.reason = "key";
      } else if (revisionChanged) {
        state.lastRevision = revision;
        if (!latestRef.current.isRelevant || latestRef.current.isRelevant(undefined)) {
          state.dirty = true;
          state.reason = "revision";
        }
      }
    }

    if (!active) {
      abortInFlight(true);
      return;
    }

    flushRef.current();
  }, [active, enabled, key, revision, syncOnMount, abortInFlight]);

  useEffect(() => {
    if (!enabled || !subscribe) return;
    let disposed = false;
    let cleanup: (() => void) | undefined;

    const handleEvent = (event?: TEvent) => {
      if (disposed) return;
      markDirty("event", event, true);
    };

    const result = subscribe(handleEvent);
    if (typeof result === "function") {
      cleanup = result;
    } else if (result && typeof (result as PromiseLike<void | (() => void)>).then === "function") {
      void Promise.resolve(result).then((stop) => {
        if (typeof stop !== "function") return;
        if (disposed) stop();
        else cleanup = stop;
      }).catch((error: unknown) => {
        if (!disposed) latestRef.current.onError?.(error);
      });
    }

    return () => {
      disposed = true;
      cleanup?.();
      cleanup = undefined;
    };
  }, [enabled, subscribe, markDirty]);

  return { invalidate, clearDirty };
}
