import {
  EMPTY_AGENT_CONTEXT,
  agentContextKey,
  selectAgentContext,
  type AgentContextSelection,
} from "@research-assistant/core/agent";

import type { AgentCanvasMessage, AgentCanvasMessageOptions } from "../AgentCanvasMessage";
import { recommendationDraftKey, recommendationSubmissionKey } from "../context/contextRecommendationDraft";
import { contextStorageKey, writeConversationContext } from "../context/contextStorage";

export const INDEPENDENT_SELECTED_STORAGE_KEY = "research-assistant:independent-selected";
export const CONVERSATION_PENDING_STORAGE_KEY = "research-assistant:conversation-pending";

export function contextAutoStorageKey(conversationId: string): string {
  return `research-assistant:context-auto:${conversationId}`;
}

export function contextAutoSignature(candidates: readonly AgentContextSelection[]): string {
  if (candidates.length === 1) {
    return agentContextKey(candidates[0]!.resource);
  }
  return JSON.stringify(candidates.map(item => agentContextKey(item.resource)));
}

/** Monotonic epoch/generation tracker used to invalidate stale async navigation & metadata reads. */
export class NavigationEpochController {
  #epoch = 0;

  get current(): number {
    return this.#epoch;
  }

  advance(): number {
    this.#epoch += 1;
    return this.#epoch;
  }

  isCurrent(capturedEpoch: number): boolean {
    return this.#epoch === capturedEpoch;
  }

  captureGuard(): () => boolean {
    const captured = this.#epoch;
    return () => this.#epoch === captured;
  }
}

/** Single-flight gate for external `AgentCanvasMessage` requests sent through `AgentCanvasShell`. */
export class PendingCanvasMessageGate {
  #active: AgentCanvasMessage | null = null;

  get current(): AgentCanvasMessage | null {
    return this.#active;
  }

  get hasActive(): boolean {
    return this.#active !== null;
  }

  enqueue(
    input: {
      readonly text: string;
      readonly resources?: AgentCanvasMessage["resources"];
      readonly options?: AgentCanvasMessageOptions;
    },
    onPublish: (message: AgentCanvasMessage | null) => void,
  ): Promise<void> {
    if (this.#active !== null) {
      return Promise.reject(new Error("聊天窗正在处理请求，请稍后重试。"));
    }
    return new Promise<void>((resolve, reject) => {
      const finish = (settle: () => void): void => {
        if (this.#active !== request) {
          return;
        }
        this.#active = null;
        onPublish(null);
        settle();
      };
      const request: AgentCanvasMessage = {
        text: input.text,
        ...(input.resources ? { resources: input.resources } : {}),
        ...(input.options ? { options: input.options } : {}),
        resolve: () => finish(resolve),
        reject: reason => finish(() => reject(reason)),
      };
      this.#active = request;
      onPublish(request);
    });
  }

  rejectActive(reason: unknown): void {
    this.#active?.reject(reason);
    this.#active = null;
  }
}

export type StartupIndependentSelection =
  | { readonly kind: "none" }
  | { readonly kind: "pending"; readonly conversationId: string }
  | { readonly kind: "persisted"; readonly conversationId: string };

/** Centralizes all `localStorage` pointers & cleanup rules for independent Agent conversations. */
export const independentSessionStorage = {
  readStartupSelection(storage: Pick<Storage, "getItem">): StartupIndependentSelection {
    const saved = storage.getItem(INDEPENDENT_SELECTED_STORAGE_KEY);
    if (!saved) {
      return { kind: "none" };
    }
    if (saved === storage.getItem(CONVERSATION_PENDING_STORAGE_KEY)) {
      return { kind: "pending", conversationId: saved };
    }
    return { kind: "persisted", conversationId: saved };
  },

  readSelectedId(storage: Pick<Storage, "getItem">): string | null {
    return storage.getItem(INDEPENDENT_SELECTED_STORAGE_KEY);
  },

  isPendingId(storage: Pick<Storage, "getItem">, conversationId: string): boolean {
    return storage.getItem(CONVERSATION_PENDING_STORAGE_KEY) === conversationId;
  },

  selectPersisted(storage: Pick<Storage, "setItem">, conversationId: string): void {
    storage.setItem(INDEPENDENT_SELECTED_STORAGE_KEY, conversationId);
  },

  clearObsoleteSelectionIfMatching(
    storage: Pick<Storage, "getItem" | "removeItem">,
    obsoleteId: string,
  ): void {
    if (storage.getItem(INDEPENDENT_SELECTED_STORAGE_KEY) === obsoleteId) {
      storage.removeItem(INDEPENDENT_SELECTED_STORAGE_KEY);
    }
  },

  preparePendingDraft(
    storage: Pick<Storage, "getItem" | "setItem">,
    defaultCandidates: AgentContextSelection | readonly AgentContextSelection[] | undefined,
    generateId: () => string = () => crypto.randomUUID(),
  ): string {
    const existing = storage.getItem(CONVERSATION_PENDING_STORAGE_KEY);
    const nextId = existing ?? generateId();
    if (!existing) {
      const list = Array.isArray(defaultCandidates)
        ? defaultCandidates.slice(0, 32)
        : defaultCandidates
          ? [defaultCandidates]
          : [];
      let initialContext = EMPTY_AGENT_CONTEXT;
      for (const item of list) {
        initialContext = selectAgentContext(initialContext, item, "persistent");
      }
      writeConversationContext(nextId, initialContext, storage);
      if (list.length > 0) {
        storage.setItem(contextAutoStorageKey(nextId), contextAutoSignature(list));
      }
      storage.setItem(CONVERSATION_PENDING_STORAGE_KEY, nextId);
    }
    storage.setItem(INDEPENDENT_SELECTED_STORAGE_KEY, nextId);
    return nextId;
  },

  confirmPersisted(
    storage: Pick<Storage, "getItem" | "removeItem">,
    conversationId: string,
  ): boolean {
    if (storage.getItem(CONVERSATION_PENDING_STORAGE_KEY) === conversationId) {
      storage.removeItem(CONVERSATION_PENDING_STORAGE_KEY);
    }
    return storage.getItem(INDEPENDENT_SELECTED_STORAGE_KEY) === conversationId;
  },

  purgeDeletedConversation(
    storage: Pick<Storage, "getItem" | "removeItem">,
    conversationId: string,
  ): void {
    storage.removeItem(recommendationDraftKey(conversationId));
    storage.removeItem(recommendationSubmissionKey(conversationId));
    storage.removeItem(contextStorageKey(conversationId));
    storage.removeItem(`research-assistant:independent-draft:${conversationId}`);
    storage.removeItem(`research-assistant:independent-goal-draft:${conversationId}`);
    storage.removeItem(`research-assistant:independent-pending:${conversationId}`);
    storage.removeItem(`research-assistant:independent-input:${conversationId}`);
    storage.removeItem(contextAutoStorageKey(conversationId));
    if (storage.getItem(INDEPENDENT_SELECTED_STORAGE_KEY) === conversationId) {
      storage.removeItem(INDEPENDENT_SELECTED_STORAGE_KEY);
    }
  },
} as const;
