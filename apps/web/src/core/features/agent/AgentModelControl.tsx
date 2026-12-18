import type { LlmConfiguration, LlmModelDescriptor, LlmModelSelection, LlmProviderId } from "@research-assistant/core/ai";
import { useEffect, useMemo, useRef, useState } from "react";
import { aiAssistanceErrorMessage, getAiAssistanceGateway, type AiAssistanceGateway, } from "../../services/aiAssistanceGateway";

export type AgentModelGateway = Pick<AiAssistanceGateway, "getLlmConfiguration" | "fetchLlmProviderModels">;
import { AgentModelPicker, type AgentModelProviderGroup } from "./AgentModelPicker";
import {
  readConversationModelSelection,
  readLastUsedModelSelection,
  writeConversationModelSelection,
  writeLastUsedModelSelection,
} from "./agentModelMemory";
import { useAgentRequestGuard } from "./useAgentMountedGuard";
import { cacheLlmModels, readCachedLlmModels } from "../models/llmModelCatalogCache";
import {
  preferredSelection,
  providerReady,
  resolvedSelection,
  resolveValidReasoningEffort,
  selectionReadyForKind,
} from "../models/llmRouteSelection";
import { LLM_CONFIGURATION_CHANGED_EVENT } from "../models/llmConfigurationEvents";

export interface AgentModelControlProps {
  readonly route: string;
  readonly label: string;
  readonly disabled: boolean;
  readonly gateway?: AgentModelGateway;
  readonly modelKind?: "text" | "vision";
  readonly selection?: LlmModelSelection | undefined;
  readonly conversationId?: string | null | undefined;
  readonly conversationPending?: boolean | undefined;
  readonly conversationLastModel?: LlmModelSelection | undefined;
  readonly persistSelection?: boolean | undefined;
  readonly onSelection: (selection: LlmModelSelection | undefined) => void;
}

function sanitizeSelectionForProvider(next: LlmModelSelection): LlmModelSelection {
  if (next.providerId === "openai") return next;
  const { serviceTier: _dropped, ...rest } = next;
  return rest;
}

export function AgentModelControl({
  disabled,
  route,
  label: accessibleLabel,
  gateway: providedGateway,
  modelKind = "text",
  selection: providedSelection,
  conversationId,
  conversationPending = false,
  conversationLastModel,
  persistSelection,
  onSelection,
}: AgentModelControlProps): React.JSX.Element {
  const defaultGateway = useMemo(() => getAiAssistanceGateway(), []);
  const gateway = providedGateway ?? defaultGateway;
  const memoryEnabled = persistSelection ?? (providedGateway === undefined || conversationId !== undefined);
  const [configuration, setConfiguration] = useState<LlmConfiguration | undefined>(undefined);
  const [internalSelection, setInternalSelection] = useState<LlmModelSelection | undefined>(undefined);
  const [modelsByProvider, setModelsByProvider] = useState<Partial<Record<LlmProviderId, readonly LlmModelDescriptor[]>>>({});
  const [loadingProviders, setLoadingProviders] = useState<Partial<Record<LlmProviderId, boolean>>>({});
  const [catalogRevision, setCatalogRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | undefined>(undefined);
  const userTouchedInConversationRef = useRef<string | null>(null);
  const lastConversationScopeRef = useRef<string | null>(null);
  const beginConfigurationRequest = useAgentRequestGuard();
  const beginModelsRequest = useAgentRequestGuard();

  function resolveRememberedOrDefault(next: LlmConfiguration): LlmModelSelection | undefined {
    if (selectionReadyForKind(next, providedSelection, modelKind)) {
      return sanitizeSelectionForProvider(providedSelection);
    }
    if (memoryEnabled) {
      if (!conversationPending && conversationId) {
        const savedConv = readConversationModelSelection(conversationId);
        if (selectionReadyForKind(next, savedConv, modelKind)) {
          return sanitizeSelectionForProvider(savedConv);
        }
        if (selectionReadyForKind(next, conversationLastModel, modelKind)) {
          const lastUsed = readLastUsedModelSelection(route);
          const merged: LlmModelSelection =
            conversationLastModel.reasoningEffort === undefined
            && lastUsed?.providerId === conversationLastModel.providerId
            && lastUsed.modelId === conversationLastModel.modelId
              ? lastUsed
              : conversationLastModel;
          return sanitizeSelectionForProvider(merged);
        }
      }
      const lastUsed = readLastUsedModelSelection(route);
      if (selectionReadyForKind(next, lastUsed, modelKind)) {
        return sanitizeSelectionForProvider(lastUsed);
      }
    }
    const fallbackRoute = resolvedSelection(next, route);
    return fallbackRoute ? sanitizeSelectionForProvider(fallbackRoute) : undefined;
  }

  useEffect(() => {
    const load = (): void => {
      const active = beginConfigurationRequest();
      void gateway.getLlmConfiguration()
        .then(async (next) => {
        if (!active())
          return;
        setConfiguration(next);
        setCatalogRevision((revision) => revision + 1);
        const providedSelectionReady = selectionReadyForKind(next, providedSelection, modelKind);
        let nextSelection = resolveRememberedOrDefault(next);
        if (nextSelection === undefined) {
          const provider = next.providers.find((item) => item.modelKinds.includes(modelKind) && providerReady(item));
          if (provider !== undefined) {
            const cached = readCachedLlmModels(provider.providerId);
            const result = cached ?? (await gateway.fetchLlmProviderModels(provider.providerId)).models;
            if (cached === undefined)
              cacheLlmModels(provider.providerId, result);
            const model = result.find((item) => item.isDefault) ?? result[0];
            if (model !== undefined) {
              nextSelection = sanitizeSelectionForProvider(preferredSelection(provider.providerId, model));
            }
          }
        }
        if (!active())
          return;
        setInternalSelection(nextSelection);
        if (providedSelection === undefined || !providedSelectionReady) {
          onSelection(nextSelection);
        }
      })
        .catch((reason: unknown) => {
        if (active())
          setError(aiAssistanceErrorMessage(reason));
      })
        .finally(() => {
        if (active())
          setLoading(false);
      });
    };
    load();
    window.addEventListener(LLM_CONFIGURATION_CHANGED_EVENT, load);
    return () => window.removeEventListener(LLM_CONFIGURATION_CHANGED_EVENT, load);
  }, [
    beginConfigurationRequest,
    gateway,
    memoryEnabled,
    modelKind,
    onSelection,
    providedSelection,
    route,
  ]);

  useEffect(() => {
    if (!memoryEnabled || configuration === undefined || providedSelection !== undefined) {
      return;
    }
    const convScopeKey = `${conversationId ?? ""}:${conversationPending ? "pending" : "persisted"}`;
    const previousScopeKey = lastConversationScopeRef.current;
    if (previousScopeKey !== convScopeKey) {
      lastConversationScopeRef.current = convScopeKey;
      const promotedFromPending =
        !conversationPending
        && Boolean(conversationId)
        && previousScopeKey === `${conversationId}:pending`;
      if (
        promotedFromPending
        && conversationId
        && readConversationModelSelection(conversationId) === undefined
        && conversationLastModel === undefined
        && internalSelection !== undefined
        && userTouchedInConversationRef.current === `${conversationId}:pending`
      ) {
        writeConversationModelSelection(conversationId, internalSelection);
        userTouchedInConversationRef.current = convScopeKey;
        return;
      }
      userTouchedInConversationRef.current = null;
    }
    if (userTouchedInConversationRef.current === convScopeKey) {
      return;
    }
    const desired = resolveRememberedOrDefault(configuration);
    if (desired === undefined) {
      return;
    }
    if (!conversationPending && conversationId && readConversationModelSelection(conversationId) === undefined && conversationLastModel !== undefined) {
      writeConversationModelSelection(conversationId, desired);
    }
    if (
      internalSelection?.providerId !== desired.providerId
      || internalSelection?.modelId !== desired.modelId
      || internalSelection?.reasoningEffort !== desired.reasoningEffort
      || internalSelection?.serviceTier !== desired.serviceTier
    ) {
      setInternalSelection(desired);
      onSelection(desired);
    }
  }, [
    configuration,
    conversationId,
    conversationPending,
    conversationLastModel?.providerId,
    conversationLastModel?.modelId,
    conversationLastModel?.reasoningEffort,
    memoryEnabled,
    providedSelection,
    route,
  ]);

  useEffect(() => {
    if (providedSelection !== undefined)
      setInternalSelection(providedSelection);
  }, [providedSelection]);
  const selection = providedSelection ?? internalSelection;
  const readyProviders = useMemo(
    () => (configuration?.providers ?? []).filter((item) => item.modelKinds.includes(modelKind) && providerReady(item)),
    [configuration, modelKind],
  );
  const readyProviderIdsKey = readyProviders.map((item) => item.providerId).join(",");
  useEffect(() => {
    const active = beginModelsRequest();
    const targetIds = new Set<LlmProviderId>(readyProviders.map((item) => item.providerId));
    if (selection !== undefined) {
      targetIds.add(selection.providerId);
    }
    if (targetIds.size === 0) {
      setModelsByProvider({});
      setLoadingProviders({});
      return;
    }
    const initialCached: Partial<Record<LlmProviderId, readonly LlmModelDescriptor[]>> = {};
    const pendingFlags: Partial<Record<LlmProviderId, boolean>> = {};
    for (const providerId of targetIds) {
      const cached = readCachedLlmModels(providerId);
      if (cached !== undefined) {
        initialCached[providerId] = cached;
      } else {
        pendingFlags[providerId] = true;
      }
    }
    if (Object.keys(initialCached).length > 0) {
      setModelsByProvider((current) => ({ ...current, ...initialCached }));
    }
    setLoadingProviders(pendingFlags);
    for (const providerId of targetIds) {
      const hasCached = initialCached[providerId] !== undefined;
      void gateway.fetchLlmProviderModels(providerId)
        .then((result) => {
        if (!active() || result.providerId !== providerId)
          return;
        cacheLlmModels(result.providerId, result.models);
        setModelsByProvider((current) => ({ ...current, [providerId]: result.models }));
        setLoadingProviders((current) => ({ ...current, [providerId]: false }));
      })
        .catch((reason: unknown) => {
        if (!active())
          return;
        setLoadingProviders((current) => ({ ...current, [providerId]: false }));
        if (providerId === selection?.providerId && !hasCached) {
          setError(aiAssistanceErrorMessage(reason));
        }
      });
    }
  }, [beginModelsRequest, catalogRevision, gateway, readyProviderIdsKey, selection?.providerId]);
  const models = useMemo(
    () => (selection === undefined ? [] : (modelsByProvider[selection.providerId] ?? [])),
    [modelsByProvider, selection],
  );
  const providerGroups: readonly AgentModelProviderGroup[] = useMemo(
    () => readyProviders.map((item) => ({
      providerId: item.providerId,
      displayName: item.displayName,
      models: modelsByProvider[item.providerId] ?? [],
      loading: loadingProviders[item.providerId] === true,
    })),
    [loadingProviders, modelsByProvider, readyProviders],
  );
  const provider = configuration?.providers.find((item) => item.providerId === selection?.providerId);
  const selectedModel = models.find((item) => item.id === selection?.modelId);
  const efforts = selectedModel?.supportedReasoningEfforts ?? [];
  const supportsEffortSlider = selection?.providerId === "openai" || efforts.length > 0;
  const selectedEffort = resolveValidReasoningEffort(selectedModel, selection?.reasoningEffort);
  const modelLabel = selection === undefined
    ? error ?? (loading ? "正在读取模型…" : "未配置文本模型")
    : selectedModel?.displayName ?? selection.modelId;
  const fullLabel = selection === undefined
    ? modelLabel
    : `${provider?.displayName ?? selection.providerId} · ${modelLabel}`;
  const defaultSelection = configuration === undefined ? undefined : resolvedSelection(configuration, route);
  const defaultProviderModels = defaultSelection === undefined ? [] : (modelsByProvider[defaultSelection.providerId] ?? []);
  const defaultModel = defaultProviderModels.find(model => model.id === defaultSelection?.modelId);
  const defaultEffort = resolveValidReasoningEffort(defaultModel, defaultSelection?.reasoningEffort);
  const isDefault = selection?.providerId === defaultSelection?.providerId
    && selection?.modelId === defaultSelection?.modelId && selectedEffort === defaultEffort;
  useEffect(() => {
    if (selection === undefined || selectedModel === undefined) {
      return;
    }
    const currentEffort = selection.reasoningEffort;
    if (currentEffort === undefined) {
      return;
    }
    if (selectedModel.supportedReasoningEfforts.includes(currentEffort)) {
      return;
    }
    const repairedEffort = resolveValidReasoningEffort(selectedModel);
    const { reasoningEffort: _dropped, ...base } = selection;
    const next = sanitizeSelectionForProvider(
      repairedEffort === undefined ? base : { ...base, reasoningEffort: repairedEffort },
    );
    if (providedSelection === undefined && memoryEnabled) {
      const lastUsed = readLastUsedModelSelection(route);
      if (
        lastUsed !== undefined
        && lastUsed.providerId === selection.providerId
        && lastUsed.modelId === selection.modelId
        && lastUsed.reasoningEffort === currentEffort
      ) {
        writeLastUsedModelSelection(route, next);
      }
      if (conversationId && !conversationPending) {
        writeConversationModelSelection(conversationId, next);
      }
    }
    setInternalSelection(next);
    onSelection(next);
  }, [conversationId, conversationPending, memoryEnabled, onSelection, providedSelection, route, selectedModel, selection]);
  useEffect(() => {
    if (configuration === undefined || selection === undefined || loading || models.length === 0
      || loadingProviders[selection.providerId] === true
      || models.some((model) => model.id === selection.modelId)) {
      return;
    }
    const fallback = models.find((model) => model.isDefault) ?? models[0];
    if (fallback === undefined)
      return;
    const next = sanitizeSelectionForProvider(preferredSelection(selection.providerId, fallback));
    setInternalSelection(next);
    onSelection(next);
  }, [configuration, loading, loadingProviders, models, onSelection, selection]);
  function choose(next: LlmModelSelection): void {
    const sanitized = sanitizeSelectionForProvider(next);
    if (memoryEnabled) {
      userTouchedInConversationRef.current = `${conversationId ?? ""}:${conversationPending ? "pending" : "persisted"}`;
      writeLastUsedModelSelection(route, sanitized);
      if (conversationId) {
        writeConversationModelSelection(conversationId, sanitized);
      }
    }
    setInternalSelection(sanitized);
    onSelection(sanitized);
  }
  return <AgentModelPicker disabled={disabled || selection === undefined} label={accessibleLabel} modelLabel={modelLabel} title={error ?? fullLabel} providerId={selection?.providerId} modelId={selection?.modelId} models={models} providerGroups={providerGroups} efforts={efforts} effort={selectedEffort} openAi={supportsEffortSlider} fastMode={selection?.serviceTier === "fast"} supportsFastMode={selection?.providerId === "openai" && selectedModel?.supportsFastMode === true} isDefault={isDefault} canUseDefault={defaultSelection !== undefined} onDefault={() => {
    if (!defaultSelection)
      return;
    const { providerId, modelId } = defaultSelection;
    const nextEffort = resolveValidReasoningEffort(defaultModel, defaultSelection.reasoningEffort);
    choose({
      providerId,
      modelId,
      ...(nextEffort === undefined ? {} : { reasoningEffort: nextEffort }),
    });
  }} onReset={() => {
      if (!defaultSelection)
        return;
      const { providerId, modelId } = defaultSelection;
      const nextEffort = resolveValidReasoningEffort(defaultModel, defaultSelection.reasoningEffort);
      choose({
        providerId,
        modelId,
        ...(nextEffort === undefined ? {} : { reasoningEffort: nextEffort }),
        ...(providerId === "openai" && selection?.serviceTier !== undefined ? { serviceTier: selection.serviceTier } : {}),
      });
    }} onModel={(modelId) => {
      if (!selection)
        return;
      const model = models.find((item) => item.id === modelId);
      if (model)
        choose(preferredSelection(selection.providerId, model));
    }} onProviderModel={(targetProviderId, modelId) => {
      const list = modelsByProvider[targetProviderId] ?? [];
      const model = list.find((item) => item.id === modelId);
      if (model) {
        choose(preferredSelection(targetProviderId, model));
      }
    }} onEffort={(reasoningEffort) => {
    if (selection)
      choose({ ...selection, reasoningEffort });
  }} onFastMode={(fastMode) => {
    if (selection && selection.providerId === "openai") {
      choose({ ...selection, serviceTier: fastMode ? "fast" : "default" });
    }
  }}/>;
}
