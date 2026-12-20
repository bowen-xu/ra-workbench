import { useNativeConversationContext } from "./useNativeConversationContext";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { freezeAgentContext, EMPTY_AGENT_CONTEXT, type AgentContextState } from "@research-assistant/core/agent";
import { readConversationContext, subscribeConversationContext, writeConversationContext } from "./contextStorage";
import { AgentContextControl } from "./AgentContextControl";
import { ContextConfigurationRecovery } from "./ContextConfigurationRecovery";
import { agentContextGateway, type AgentContextGateway } from "../../../services/agentContextGateway";
import { contextComposerResources, turnContextResources } from "./contextComposerResources";
import type { AgentResourceGateways } from "../agentResourceGateways";
import { notify } from "../../../services/notifications";
import { agentEventBus } from "../bus/agentEventBus";
import { useContextRecommendations } from "./useContextRecommendations";
import { useAgentContextSuggestions } from "./AgentContextProvider";
import { useCaptureAgentNavigation } from "../AgentCanvasNavigationGuard";
import { useAgentExtensions } from "../../../extensions/AgentExtensionProvider";
/** Keyed by conversation by its host; configuration never enters the Agent loop. */

export function useContextContribution(id: string | null, disabled: boolean, existing?: AgentResourceGateways, _resourceId?: string, pending = false, gateway: AgentContextGateway = agentContextGateway, access: {
  readonly readOnly?: boolean;
} = {}) {
  const [context, setContext] = useState(() => {
    try {
      return id ? readConversationContext(id) : EMPTY_AGENT_CONTEXT;
    } catch {
      return EMPTY_AGENT_CONTEXT;
    }
  });
  const persisted = useRef<{ id: string | null; signature: string | null }>({ id, signature: null });
  if (persisted.current.id !== id) {
    persisted.current = { id, signature: null };
  }
  useEffect(() => {
    try {
      setContext(id ? readConversationContext(id) : EMPTY_AGENT_CONTEXT);
    } catch {
      setContext(EMPTY_AGENT_CONTEXT);
      notify.error("无法读取对话上下文，请重试。");
    }
    return id ? subscribeConversationContext(id, () => {
      try {
        setContext(readConversationContext(id));
      } catch {
        notify.error("无法读取对话上下文，请重试。");
      }
    }) : undefined;
  }, [id]);
  const handleNativeContextChange = useCallback((state: AgentContextState) => {
    persisted.current = { id, signature: JSON.stringify(state) };
    setContext(state);
  }, [id]);
  const native = useNativeConversationContext(id, pending, gateway, handleNativeContextChange, () => notify.error("无法恢复对话上下文，请重试。"), access);
  const readOnly = Boolean(access.readOnly) || native.inherited !== null;
  async function change(next: AgentContextState): Promise<void> {
    if (!id || readOnly)
      return;
    if (pending) {
      try {
        writeConversationContext(id, next);
        setContext(next);
      } catch (reason) {
        notify.error("无法保存对话上下文，请重试。");
        throw reason;
      }
      return;
    }
    try {
      await native.save(next);
    } catch (reason) {
      notify.error("无法保存对话上下文，请重试。");
      throw reason;
    }
  }
  async function flush(): Promise<void> {
    if (!id || readOnly || pending)
      return;
    const signature = JSON.stringify(context);
    if (persisted.current.id === id && persisted.current.signature === signature)
      return;
    await native.save(context);
  }
  const opened = useAgentContextSuggestions();
  const extensions = useAgentExtensions();
  const captureDirectoryNavigation = useCaptureAgentNavigation();
  const resources = useMemo(() => contextComposerResources(gateway, existing, opened, extensions), [gateway, existing, opened, extensions]);
  const recommendations = useContextRecommendations(id, context, pending);
  const recovery = id && native.recovery ? <ContextConfigurationRecovery conversationId={id} recovery={native.recovery} detail={native.detail} conflicts={native.conflicts} onRetry={() => void native.retry().catch(() => notify.error("无法核对对话上下文，请重试。"))} onRepair={() => void native.repair().catch(() => notify.error("无法修复对话上下文，请重试。"))} onResolve={(conflict, action) => void native.resolve(conflict, action).catch(() => notify.error("无法处理上下文冲突，请重试。"))}/> : null;
  return {
    resources,
    context,
    change,
    ready: native.ready,
    loading: native.loading,
    saving: native.saving,
    inherited: native.inherited,
    recovery,
    flush,
    controls: id ? <AgentContextControl recommendations={recommendations} pending={pending} conversationId={id} state={context} onChange={change} gateway={gateway} inheritedContext={native.inherited} disabled={disabled || readOnly || (!pending && !native.ready) || native.loading || native.saving} captureDirectoryNavigation={captureDirectoryNavigation} onDirectoryChanged={directory => agentEventBus.emitDirectoryChanged({ id, directory })}/> : null,
    selected: (input: Parameters<typeof turnContextResources>[0], requestId: string) => [
      ...freezeAgentContext(recommendations.capture(requestId)).map(item => item.resource),
      ...turnContextResources(input),
    ],
    accept: async (requestId: string) => {
      if (!native.ready)
        throw new Error("CONTEXT_CONFIGURATION_NOT_READY");
      if (readOnly)
        return;
      const next = recommendations.prepareCommit(requestId);
      await native.save(next);
      recommendations.completeCommit(requestId);
    },
  };
}
