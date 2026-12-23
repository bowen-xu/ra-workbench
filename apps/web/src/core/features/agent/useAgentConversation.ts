import { useCallback, useEffect, useRef, useState } from "react";
import { AgentConversationController, type AgentConversationSnapshot, type AgentLoadEarlierOptions } from "./conversationController";
import { agentCatalogGateway, agentSessionGateway } from "../../services/agentGateway";
import { notify } from "../../services/notifications";
import type { AgentSessionGateway } from "@research-assistant/data/agent";
import { agentHistoryErrorMessage } from "./agentHistoryError";

const projectionCache = new Map<string, AgentConversationSnapshot["projection"]>();
const MAX_CACHED_CONVERSATIONS = 24;
const RECONNECT_DELAYS_MS = [1_500, 3_000, 6_000, 12_000, 20_000] as const;
const NON_RECOVERABLE_ERROR_STRINGS = new Set([
  "historySnapshotTooLarge",
  "corrupt",
  "notFound",
  "invalidInput",
]);

function isRecoverableHistoryError(error: unknown): boolean {
  if (typeof error === "string") {
    return !NON_RECOVERABLE_ERROR_STRINGS.has(error);
  }
  if (error && typeof error === "object") {
    if ("name" in error && error.name === "AgentSessionDecodeError") {
      return false;
    }
    if ("code" in error && error.code === "agent_legacy_migration_incomplete") {
      return false;
    }
  }
  return true;
}

function cacheProjection(id: string, projection: AgentConversationSnapshot["projection"]): void {
  if (!projection)
    return;
  projectionCache.delete(id);
  projectionCache.set(id, projection);
  while (projectionCache.size > MAX_CACHED_CONVERSATIONS) {
    const oldest = projectionCache.keys().next().value;
    if (oldest === undefined)
      break;
    projectionCache.delete(oldest);
  }
}
/** Test-only reset; production keeps recent projections across panel remounts. */
export function resetAgentConversationProjectionCacheForTests(): void {
  projectionCache.clear();
}
const empty: AgentConversationSnapshot = {
  status: "idle",
  projection: null,
  error: null,
};

export interface AgentConversationView extends AgentConversationSnapshot {
  readonly reconnect: () => void;
  readonly hasEarlierTurns: boolean;
  readonly loadingEarlier: boolean;
  readonly loadEarlier: (options?: AgentLoadEarlierOptions) => Promise<boolean>;
}
const emptyView: AgentConversationView = {
  ...empty,
  reconnect: () => undefined,
  hasEarlierTurns: false,
  loadingEarlier: false,
  loadEarlier: async () => false,
};

export interface AgentConversationAccess {
  readonly identity: string;
  readonly gateway: AgentSessionGateway;
}

export function useAgentConversation(id: string | null, activation?: object | null, access?: AgentConversationAccess): AgentConversationView {
  const storageIdentity = access?.identity ?? "desktop";
  const gateway = access?.gateway ?? agentSessionGateway;
  const [owned, setOwned] = useState<{
    id: string;
    storageIdentity: string;
    gateway: AgentSessionGateway;
    activation: object | null | undefined;
    snapshot: AgentConversationSnapshot;
  } | null>(null);
  const controllerRef = useRef<AgentConversationController | null>(null);
  useEffect(() => {
    if (!id) {
      controllerRef.current = null;
      setOwned(null);
      return;
    }
    const identity = JSON.stringify([storageIdentity, id.toLowerCase()]);
    const cached = projectionCache.get(identity) ?? undefined;
    const controller = new AgentConversationController(gateway, cached);
    controllerRef.current = controller;
    let disposed = false;
    let retryAttempt = 0;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let notifiedCurrentOutage = false;

    const clearRetryTimer = (): void => {
      if (retryTimer !== null) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
    };

    const triggerImmediateReconnect = (): void => {
      if (disposed) return;
      const current = controller.getSnapshot();
      if (current.status === "paused") {
        clearRetryTimer();
        retryAttempt = 0;
        void controller.resume();
        return;
      }
      if (current.status === "error" && isRecoverableHistoryError(current.error)) {
        clearRetryTimer();
        retryAttempt = 0;
        void controller.resume();
      }
    };

    const unsubscribe = controller.subscribe(() => {
      const next = controller.getSnapshot();
      cacheProjection(identity, next.projection);
      setOwned({
        id,
        storageIdentity,
        gateway,
        activation,
        snapshot: next,
      });
      if (next.status === "ready") {
        clearRetryTimer();
        retryAttempt = 0;
        notifiedCurrentOutage = false;
        return;
      }
      if (next.status === "error") {
        if (!notifiedCurrentOutage) {
          notifiedCurrentOutage = true;
          notify.error(agentHistoryErrorMessage(next.error, id));
        }
        if (
          !disposed
          && isRecoverableHistoryError(next.error)
          && retryAttempt < RECONNECT_DELAYS_MS.length
          && retryTimer === null
        ) {
          const delayMs = RECONNECT_DELAYS_MS[retryAttempt]!;
          retryAttempt += 1;
          retryTimer = setTimeout(() => {
            retryTimer = null;
            if (!disposed && controller.getSnapshot().status === "error") {
              void controller.resume();
            }
          }, delayMs);
        }
      }
    });

    const onVisibilityChange = (): void => {
      if (typeof document !== "undefined" && document.visibilityState === "visible") {
        triggerImmediateReconnect();
      }
    };
    if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
      document.addEventListener("visibilitychange", onVisibilityChange);
    }

    let unlistenActivity: (() => void) | undefined;
    const subscribeActivity = agentCatalogGateway?.subscribeActivity;
    if (typeof subscribeActivity === "function") {
      void subscribeActivity(() => {
        triggerImmediateReconnect();
      }).then(
        unlisten => {
          if (disposed) {
            unlisten();
          } else {
            unlistenActivity = unlisten;
          }
        },
        () => undefined,
      );
    }

    void controller.open(id);
    return () => {
      disposed = true;
      clearRetryTimer();
      unlistenActivity?.();
      unlistenActivity = undefined;
      if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
      unsubscribe();
      if (controllerRef.current === controller)
        controllerRef.current = null;
      controller.dispose();
    };
  }, [id, activation, storageIdentity, gateway]);
  // A repeated selection starts a fresh read; its previous ready state must not finish navigation.
  const reconnect = useCallback(() => {
    void controllerRef.current?.resume();
  }, []);
  const loadEarlier = useCallback((options?: AgentLoadEarlierOptions): Promise<boolean> => {
    return controllerRef.current?.loadEarlier(options) ?? Promise.resolve(false);
  }, []);
  return owned?.id === id && owned.activation === activation && owned.storageIdentity === storageIdentity && owned.gateway === gateway
    ? {
      ...owned.snapshot,
      reconnect,
      hasEarlierTurns: Boolean(owned.snapshot.projection?.historyWindow?.hasEarlierTurns),
      loadingEarlier: Boolean(owned.snapshot.loadingEarlier),
      loadEarlier,
    }
    : emptyView;
}
