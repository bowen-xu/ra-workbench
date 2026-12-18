// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";

import {
  AGENT_DIRECTORY_CHANGED_EVENT,
  CONVERSATION_CONTEXT_CHANGED_EVENT,
  CONVERSATION_TITLE_CHANGED_EVENT,
  OPEN_AGENT_CONVERSATION,
  agentEventBus,
  type OpenAgentConversation,
} from "./agentEventBus";

describe("agentEventBus", () => {
  it("rejects requestOpenConversation when no navigation handler is subscribed", async () => {
    await expect(agentEventBus.requestOpenConversation("conv-unhandled")).rejects.toThrow(
      "当前界面未接入对话导航。",
    );
  });

  it("delivers open-conversation requests once without duplicate DOM bridge firing", async () => {
    const received: string[] = [];
    const unsubscribe = agentEventBus.onOpenConversation(request => {
      received.push(request.id);
      request.resolve();
    });

    try {
      await expect(agentEventBus.requestOpenConversation("conv-1")).resolves.toBeUndefined();
      expect(received).toEqual(["conv-1"]);
    } finally {
      unsubscribe();
    }
  });

  it("interoperates with external DOM CustomEvent dispatchers and listeners", async () => {
    const busCalls: string[] = [];
    const stopBus = agentEventBus.onConversationTitleChanged(payload => {
      busCalls.push(payload.conversationId ?? "*");
    });

    const domCalls: string[] = [];
    const domListener = (event: Event) => {
      const custom = event as CustomEvent<{ conversationId?: string }>;
      domCalls.push(custom.detail?.conversationId ?? "*");
    };
    window.addEventListener(CONVERSATION_TITLE_CHANGED_EVENT, domListener);

    try {
      agentEventBus.emitConversationTitleChanged("conv-bus");
      expect(busCalls).toEqual(["conv-bus"]);
      expect(domCalls).toEqual(["conv-bus"]);

      window.dispatchEvent(
        new CustomEvent(CONVERSATION_TITLE_CHANGED_EVENT, {
          detail: { conversationId: "conv-dom" },
        }),
      );
      expect(busCalls).toEqual(["conv-bus", "conv-dom"]);

      const openDomHandler = (event: Event) => {
        const custom = event as CustomEvent<OpenAgentConversation>;
        event.preventDefault();
        custom.detail.resolve();
      };
      window.addEventListener(OPEN_AGENT_CONVERSATION, openDomHandler);
      try {
        await expect(agentEventBus.requestOpenConversation("conv-dom-open")).resolves.toBeUndefined();
      } finally {
        window.removeEventListener(OPEN_AGENT_CONVERSATION, openDomHandler);
      }
    } finally {
      stopBus();
      window.removeEventListener(CONVERSATION_TITLE_CHANGED_EVENT, domListener);
    }
  });

  it("filters context and storage recovery subscriptions to the matching target", () => {
    const targetHandler = vi.fn();
    const otherHandler = vi.fn();
    const stopTarget = agentEventBus.onConversationContextChanged("conv-a", targetHandler);
    const stopOther = agentEventBus.onConversationContextChanged("conv-b", otherHandler);

    const directoryHandler = vi.fn();
    const stopDirectory = agentEventBus.onDirectoryChanged(directoryHandler);

    try {
      agentEventBus.emitConversationContextChanged("conv-a");
      expect(targetHandler).toHaveBeenCalledTimes(1);
      expect(otherHandler).not.toHaveBeenCalled();

      window.dispatchEvent(
        new CustomEvent(CONVERSATION_CONTEXT_CHANGED_EVENT, { detail: { id: "conv-b" } }),
      );
      expect(otherHandler).toHaveBeenCalledTimes(1);

      window.dispatchEvent(
        new CustomEvent(AGENT_DIRECTORY_CHANGED_EVENT, {
          detail: { id: "conv-a", directory: null },
        }),
      );
      expect(directoryHandler).toHaveBeenCalledWith({ id: "conv-a", directory: null });
    } finally {
      stopTarget();
      stopOther();
      stopDirectory();
    }
  });
});
