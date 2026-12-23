import { useEffect, useRef, useState } from "react";

import {
  agentWebAccessGateway,
  type AgentWebAccessPolicy,
  type ConversationWebAccessMode,
} from "../../../public/agent";
import { notify } from "../../../public/feedback";

export interface AgentWebAccessControlState {
  readonly effectiveEnabled: boolean;
  readonly effectiveOverride: ConversationWebAccessMode;
  readonly pendingOverride: ConversationWebAccessMode | null;
  readonly toggle: () => void;
}

export function useAgentWebAccessPolicy(options: {
  readonly activeConversationId: string | null;
  readonly persistedConversationId: string | null;
  readonly open: boolean;
  readonly initialPolicy?: AgentWebAccessPolicy | null;
  readonly skipInitialFetch?: boolean;
}): AgentWebAccessControlState {
  const { activeConversationId, persistedConversationId, open, initialPolicy, skipInitialFetch = false } = options;
  const [webAccessPolicy, setWebAccessPolicy] = useState<AgentWebAccessPolicy>(() => initialPolicy ?? {
    globalEnabled: true,
    conversationOverride: "inherit",
    effectiveEnabled: true,
  });
  const [pendingOverride, setPendingOverride] = useState<ConversationWebAccessMode | null>(null);
  const previousConversationScope = useRef<string | null>(activeConversationId);

  useEffect(() => {
    if (initialPolicy) {
      setWebAccessPolicy(initialPolicy);
      if (persistedConversationId !== null) {
        setPendingOverride(null);
      }
    }
  }, [initialPolicy, persistedConversationId]);

  useEffect(() => {
    if (previousConversationScope.current !== activeConversationId) {
      previousConversationScope.current = activeConversationId;
      setPendingOverride(null);
    }
  }, [activeConversationId]);

  useEffect(() => {
    if (skipInitialFetch) {
      return;
    }
    let live = true;
    void agentWebAccessGateway
      .getPolicy(persistedConversationId)
      .then(policy => {
        if (live) {
          setWebAccessPolicy(policy);
          if (persistedConversationId !== null) {
            setPendingOverride(null);
          }
        }
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [persistedConversationId, open, skipInitialFetch]);

  const effectiveOverride: ConversationWebAccessMode = persistedConversationId
    ? webAccessPolicy.conversationOverride
    : (pendingOverride ?? webAccessPolicy.conversationOverride);

  const effectiveEnabled =
    effectiveOverride === "allow"
      ? true
      : effectiveOverride === "deny"
        ? false
        : webAccessPolicy.globalEnabled;

  function toggle(): void {
    const nextEnabled = !effectiveEnabled;
    const nextMode: ConversationWebAccessMode =
      nextEnabled === webAccessPolicy.globalEnabled
        ? "inherit"
        : nextEnabled
          ? "allow"
          : "deny";
    if (!persistedConversationId) {
      setPendingOverride(nextMode);
      return;
    }
    const previous = webAccessPolicy;
    setWebAccessPolicy({
      globalEnabled: previous.globalEnabled,
      conversationOverride: nextMode,
      effectiveEnabled: nextEnabled,
    });
    void agentWebAccessGateway
      .setConversation(persistedConversationId, nextMode)
      .then(policy => {
        setWebAccessPolicy(policy);
      })
      .catch(() => {
        setWebAccessPolicy(previous);
        notify.error("更新本对话外部网页访问设置失败，请重试。");
      });
  }

  return {
    effectiveEnabled,
    effectiveOverride,
    pendingOverride,
    toggle,
  };
}
