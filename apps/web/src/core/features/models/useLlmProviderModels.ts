import type { LlmModelDescriptor, LlmProviderId, LlmProviderModels } from "@research-assistant/core/ai";
import { useEffect, useMemo, useRef, useState } from "react";

import { aiAssistanceErrorMessage, type AiAssistanceGateway } from "../../services/aiAssistanceGateway";
import {
  LLM_CONFIGURATION_CHANGED_EVENT,
  LLM_MODEL_CATALOG_CHANGED_EVENT,
  type LlmModelCatalogChangedDetail,
} from "./llmConfigurationEvents";
import {
  cacheLlmModels,
  isCachedLlmModelsFresh,
  readCachedLlmModels,
  readCachedLlmModelsEntry,
} from "./llmModelCatalogCache";

const PROVIDER_MODELS_SESSION_TTL_MS = 5 * 60 * 1000;

interface ProviderFetchCacheEntry {
  readonly fetchedAt: number;
  readonly result: LlmProviderModels;
}

interface GatewayModelFetchState {
  readonly entries: Map<LlmProviderId, ProviderFetchCacheEntry>;
  readonly inFlight: Map<LlmProviderId, Promise<LlmProviderModels>>;
}

const gatewayFetchCache = new WeakMap<LlmProviderModelsGateway, GatewayModelFetchState>();
const trackedGateways = new Set<WeakRef<LlmProviderModelsGateway>>();
let configInvalidationBound = false;

function invalidateAllGatewayFetchCaches(): void {
  for (const ref of [...trackedGateways]) {
    const gateway = ref.deref();
    if (!gateway) {
      trackedGateways.delete(ref);
      continue;
    }
    gatewayFetchCache.get(gateway)?.entries.clear();
  }
}

function getGatewayFetchState(gateway: LlmProviderModelsGateway): GatewayModelFetchState {
  if (!configInvalidationBound && typeof window !== "undefined") {
    configInvalidationBound = true;
    window.addEventListener(LLM_CONFIGURATION_CHANGED_EVENT, invalidateAllGatewayFetchCaches);
  }
  let state = gatewayFetchCache.get(gateway);
  if (!state) {
    state = { entries: new Map(), inFlight: new Map() };
    gatewayFetchCache.set(gateway, state);
    if (typeof WeakRef !== "undefined") {
      trackedGateways.add(new WeakRef(gateway));
    }
  }
  return state;
}

function peekFreshGatewayModels(
  gateway: LlmProviderModelsGateway,
  providerId: LlmProviderId,
): readonly LlmModelDescriptor[] | undefined {
  const entry = gatewayFetchCache.get(gateway)?.entries.get(providerId);
  if (!entry) return undefined;
  if (Date.now() - entry.fetchedAt > PROVIDER_MODELS_SESSION_TTL_MS) {
    gatewayFetchCache.get(gateway)?.entries.delete(providerId);
    return undefined;
  }
  return entry.result.models;
}

function fetchProviderModelsShared(
  gateway: LlmProviderModelsGateway,
  providerId: LlmProviderId,
  forceRefresh: boolean,
): Promise<LlmProviderModels> {
  const state = getGatewayFetchState(gateway);
  if (forceRefresh) {
    state.entries.delete(providerId);
  } else {
    const entry = state.entries.get(providerId);
    if (entry && Date.now() - entry.fetchedAt <= PROVIDER_MODELS_SESSION_TTL_MS) {
      return Promise.resolve(entry.result);
    }
  }
  const existing = state.inFlight.get(providerId);
  if (existing && !forceRefresh) {
    return existing;
  }
  const promise = gateway.fetchLlmProviderModels(providerId).then((result) => {
    if (result.providerId === providerId && result.models.length > 0) {
      state.entries.set(providerId, { fetchedAt: Date.now(), result });
    }
    return result;
  }).finally(() => {
    if (state.inFlight.get(providerId) === promise) {
      state.inFlight.delete(providerId);
    }
  });
  state.inFlight.set(providerId, promise);
  return promise;
}

export type LlmProviderModelsGateway = Pick<AiAssistanceGateway, "fetchLlmProviderModels">;

export interface UseLlmProviderModelsOptions {
  readonly gateway: LlmProviderModelsGateway;
  readonly providerIds: readonly LlmProviderId[];
  readonly revision: number;
  readonly primaryProviderId?: LlmProviderId | undefined;
  readonly onPrimaryError?: ((providerId: LlmProviderId, message: string) => void) | undefined;
}

export interface UseLlmProviderModelsResult {
  readonly modelsByProvider: Partial<Record<LlmProviderId, readonly LlmModelDescriptor[]>>;
  readonly loadingProviders: Partial<Record<LlmProviderId, boolean>>;
}

function sameModelList(
  left: readonly LlmModelDescriptor[] | undefined,
  right: readonly LlmModelDescriptor[] | undefined,
): boolean {
  if (left === right) return true;
  if (left === undefined || right === undefined || left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index]!;
    const b = right[index]!;
    if (
      a.id !== b.id
      || a.displayName !== b.displayName
      || a.isDefault !== b.isDefault
      || a.defaultReasoningEffort !== b.defaultReasoningEffort
      || a.supportsFastMode !== b.supportsFastMode
      || a.supportedReasoningEfforts.length !== b.supportedReasoningEfforts.length
      || a.supportedReasoningEfforts.some((effort, effortIndex) => effort !== b.supportedReasoningEfforts[effortIndex])
    ) {
      return false;
    }
  }
  return true;
}

function sameBooleanMap(
  left: Partial<Record<LlmProviderId, boolean>>,
  right: Partial<Record<LlmProviderId, boolean>>,
): boolean {
  const leftKeys = Object.keys(left) as LlmProviderId[];
  const rightKeys = Object.keys(right) as LlmProviderId[];
  if (leftKeys.length !== rightKeys.length) return false;
  return leftKeys.every((key) => left[key] === right[key]);
}

function normalizeProviderIds(providerIds: readonly LlmProviderId[]): readonly LlmProviderId[] {
  const unique = [...new Set(providerIds)];
  unique.sort();
  return unique;
}

/**
 * Loads and synchronizes model catalogs for multiple enabled providers.
 *
 * - Isolates request epochs per provider so switching selection among already-ready
 *   providers never cancels an in-flight fetch for another provider (e.g. Gemini).
 * - Immediately hydrates from the shared local catalog cache and stays in sync when
 *   Settings or another view updates or clears cached provider catalogs.
 * - Preserves valid cached models if a background refresh fails or returns an empty list,
 *   while pruning providers that are no longer active.
 */
export function useLlmProviderModels({
  gateway,
  providerIds,
  revision,
  primaryProviderId,
  onPrimaryError,
}: UseLlmProviderModelsOptions): UseLlmProviderModelsResult {
  const targetIdsKey = normalizeProviderIds(providerIds).join(",");
  const targetIds = useMemo<readonly LlmProviderId[]>(
    () => (targetIdsKey === "" ? [] : (targetIdsKey.split(",") as LlmProviderId[])),
    [targetIdsKey],
  );
  const [modelsByProvider, setModelsByProvider] = useState<Partial<Record<LlmProviderId, readonly LlmModelDescriptor[]>>>({});
  const [loadingProviders, setLoadingProviders] = useState<Partial<Record<LlmProviderId, boolean>>>({});

  const mountedRef = useRef(true);
  const activeTargetIdsRef = useRef<ReadonlySet<LlmProviderId>>(new Set());
  const providerEpochsRef = useRef<Map<LlmProviderId, number>>(new Map());
  const primaryProviderIdRef = useRef(primaryProviderId);
  const onPrimaryErrorRef = useRef(onPrimaryError);
  primaryProviderIdRef.current = primaryProviderId;
  onPrimaryErrorRef.current = onPrimaryError;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const activeSet = new Set<LlmProviderId>(targetIds);
    activeTargetIdsRef.current = activeSet;

    if (targetIds.length === 0) {
      providerEpochsRef.current.clear();
      setModelsByProvider((current) => (Object.keys(current).length === 0 ? current : {}));
      setLoadingProviders((current) => (Object.keys(current).length === 0 ? current : {}));
      return;
    }

    const initialCached: Partial<Record<LlmProviderId, readonly LlmModelDescriptor[]>> = {};
    const pendingFlags: Partial<Record<LlmProviderId, boolean>> = {};
    const freshInSession = new Set<LlmProviderId>();
    const forceRefresh = revision > 1;

    for (const providerId of targetIds) {
      const freshSession = forceRefresh ? undefined : peekFreshGatewayModels(gateway, providerId);
      const persistedEntry = readCachedLlmModelsEntry(providerId);
      const freshPersisted = !forceRefresh
        && providerId !== "openai"
        && persistedEntry !== undefined
        && isCachedLlmModelsFresh(providerId)
        ? persistedEntry.models
        : undefined;
      const fresh = freshSession ?? freshPersisted;
      const cached = fresh ?? persistedEntry?.models;
      if (fresh !== undefined) {
        freshInSession.add(providerId);
      }
      if (cached !== undefined) {
        initialCached[providerId] = cached;
        pendingFlags[providerId] = false;
      } else {
        pendingFlags[providerId] = true;
      }
    }

    setModelsByProvider((current) => {
      const next: Partial<Record<LlmProviderId, readonly LlmModelDescriptor[]>> = {};
      let changed = Object.keys(current).length !== targetIds.length;
      for (const providerId of targetIds) {
        const resolved = initialCached[providerId] ?? current[providerId];
        if (resolved !== undefined) {
          next[providerId] = resolved;
        }
        if (!sameModelList(current[providerId], resolved)) {
          changed = true;
        }
      }
      if (!changed && Object.keys(next).length === Object.keys(current).length) {
        return current;
      }
      return next;
    });

    setLoadingProviders((current) => {
      const next: Partial<Record<LlmProviderId, boolean>> = {};
      for (const providerId of targetIds) {
        next[providerId] = pendingFlags[providerId] === true;
      }
      return sameBooleanMap(current, next) ? current : next;
    });

    for (const existingId of [...providerEpochsRef.current.keys()]) {
      if (!activeSet.has(existingId)) {
        providerEpochsRef.current.delete(existingId);
      }
    }

    for (const providerId of targetIds) {
      if (freshInSession.has(providerId)) {
        continue;
      }
      const nextEpoch = (providerEpochsRef.current.get(providerId) ?? 0) + 1;
      providerEpochsRef.current.set(providerId, nextEpoch);
      const hasCached = initialCached[providerId] !== undefined;

      void fetchProviderModelsShared(gateway, providerId, forceRefresh)
        .then((result) => {
          if (
            !mountedRef.current
            || providerEpochsRef.current.get(providerId) !== nextEpoch
            || !activeTargetIdsRef.current.has(providerId)
            || result.providerId !== providerId
          ) {
            return;
          }
          const latestCached = readCachedLlmModels(providerId);
          const preserveCachedOnEmpty = result.models.length === 0 && (hasCached || latestCached !== undefined);
          if (!preserveCachedOnEmpty) {
            cacheLlmModels(result.providerId, result.models);
            setModelsByProvider((current) => (
              sameModelList(current[providerId], result.models)
                ? current
                : { ...current, [providerId]: result.models }
            ));
          }
          setLoadingProviders((current) => (
            current[providerId] === false ? current : { ...current, [providerId]: false }
          ));
        })
        .catch((reason: unknown) => {
          if (
            !mountedRef.current
            || providerEpochsRef.current.get(providerId) !== nextEpoch
            || !activeTargetIdsRef.current.has(providerId)
          ) {
            return;
          }
          setLoadingProviders((current) => (
            current[providerId] === false ? current : { ...current, [providerId]: false }
          ));
          const hasAnyCached = hasCached || readCachedLlmModels(providerId) !== undefined;
          if (providerId === primaryProviderIdRef.current && !hasAnyCached) {
            onPrimaryErrorRef.current?.(providerId, aiAssistanceErrorMessage(reason));
          }
        });
    }
  }, [gateway, revision, targetIds]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onCatalogChanged = (event: Event): void => {
      const detail = (event as CustomEvent<LlmModelCatalogChangedDetail>).detail;
      const affectedIds = detail?.providerId !== undefined
        ? (activeTargetIdsRef.current.has(detail.providerId) ? [detail.providerId] : [])
        : [...activeTargetIdsRef.current];
      if (affectedIds.length === 0) return;

      setModelsByProvider((current) => {
        let changed = false;
        const next: Partial<Record<LlmProviderId, readonly LlmModelDescriptor[]>> = { ...current };
        for (const providerId of affectedIds) {
          const cached = readCachedLlmModels(providerId);
          if (cached !== undefined) {
            if (!sameModelList(current[providerId], cached)) {
              next[providerId] = cached;
              changed = true;
            }
          } else if (providerId !== "openai" && providerId in next) {
            delete next[providerId];
            changed = true;
          }
        }
        return changed ? next : current;
      });

      setLoadingProviders((current) => {
        let changed = false;
        const next: Partial<Record<LlmProviderId, boolean>> = { ...current };
        for (const providerId of affectedIds) {
          if (readCachedLlmModels(providerId) !== undefined && current[providerId] !== false) {
            next[providerId] = false;
            changed = true;
          }
        }
        return changed ? next : current;
      });
    };

    window.addEventListener(LLM_MODEL_CATALOG_CHANGED_EVENT, onCatalogChanged);
    return () => window.removeEventListener(LLM_MODEL_CATALOG_CHANGED_EVENT, onCatalogChanged);
  }, []);

  return { modelsByProvider, loadingProviders };
}
