/** @vitest-environment happy-dom */

import { act, useEffect, useMemo, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { LlmConfiguration, LlmModelDescriptor, LlmProviderId, LlmProviderModels } from "@research-assistant/core/ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AiAssistanceGateway, ExtendedLlmProviderConfigDraft } from "../../services/aiAssistanceGateway";
import { selectAppStorage } from "../../runtime/appStorage";
import { AiProviderSettings } from "../settings/AiProviderSettings";
import { LLM_CONFIGURATION_CHANGED_EVENT } from "./llmConfigurationEvents";
import {
  LLM_MODEL_CATALOG_FRESH_TTL_MS,
  cacheLlmModels,
  isCachedLlmModelsFresh,
  readCachedLlmModels,
  removeCachedLlmModels,
} from "./llmModelCatalogCache";
import { providerReady } from "./llmRouteSelection";
import {
  useLlmProviderModels,
  type LlmProviderModelsGateway,
  type UseLlmProviderModelsOptions,
  type UseLlmProviderModelsResult,
} from "./useLlmProviderModels";

vi.mock("../../services/notifications", () => ({
  notify: {
    error: vi.fn(),
    info: vi.fn(),
    success: vi.fn(),
    warning: vi.fn(),
  },
}));
vi.mock("../../services/codexCatalogVersionGateway", () => ({
  codexCatalogVersionGateway: {
    getVersions: async () => ({ runtimeVersion: "0.146.0", selectedVersion: "0.146.0", availableVersions: ["0.146.0"] }),
  },
}));

const GEMINI_ID = "gemini" as LlmProviderId;

const qwenModels: readonly LlmModelDescriptor[] = [
  { id: "qwen-max", displayName: "Qwen Max", description: "", isDefault: true, supportedReasoningEfforts: [] },
];

const openAiModels: readonly LlmModelDescriptor[] = [
  { id: "gpt-5.6", displayName: "GPT-5.6", description: "", isDefault: true, defaultReasoningEffort: "medium", supportedReasoningEfforts: ["low", "medium", "high"] },
];

const geminiModels: readonly LlmModelDescriptor[] = [
  { id: "gemini-4-hydrogen", displayName: "Gemini 4 Hydrogen", description: "", isDefault: false, defaultReasoningEffort: "medium", supportedReasoningEfforts: ["low", "medium", "high", "xhigh"] },
  { id: "gemini-2.5-pro", displayName: "Gemini 2.5 Pro", description: "", isDefault: false, defaultReasoningEffort: "medium", supportedReasoningEfforts: ["low", "medium", "high"] },
];

function createDeferred<T>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (reason: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("useLlmProviderModels", () => {
  let container: HTMLDivElement;
  let root: Root;
  let latest: UseLlmProviderModelsResult;
  const storageValues = new Map<string, string>();
  const memoryStorage: Storage = {
    get length() { return storageValues.size; },
    key: (index) => [...storageValues.keys()][index] ?? null,
    getItem: (key) => storageValues.get(key) ?? null,
    setItem: (key, value) => { storageValues.set(key, value); },
    removeItem: (key) => { storageValues.delete(key); },
    clear: () => { storageValues.clear(); },
  };

  function Harness(props: UseLlmProviderModelsOptions): null {
    latest = useLlmProviderModels(props);
    return null;
  }

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    storageValues.clear();
    selectAppStorage(memoryStorage);
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    latest = { modelsByProvider: {}, loadingProviders: {} };
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    document.body.querySelector(".api-settings-backdrop")?.remove();
  });

  it("keeps slow Gemini fetch alive when primaryProviderId switches between already-ready providers", async () => {
    const geminiDeferred = createDeferred<LlmProviderModels>();
    const fetchLlmProviderModels = vi.fn((providerId: LlmProviderId) => {
      if (providerId === GEMINI_ID) return geminiDeferred.promise;
      if (providerId === "openai") return Promise.resolve({ providerId: "openai", models: openAiModels });
      return Promise.resolve({ providerId: "qwen", models: qwenModels });
    });
    const gateway: LlmProviderModelsGateway = { fetchLlmProviderModels };

    await act(async () => root.render(
      <Harness gateway={gateway} providerIds={["qwen", "openai", GEMINI_ID]} revision={1} primaryProviderId="qwen" />,
    ));

    expect(latest.modelsByProvider.qwen).toEqual(qwenModels);
    expect(latest.modelsByProvider.openai).toEqual(openAiModels);
    expect(latest.loadingProviders[GEMINI_ID]).toBe(true);

    // Switch active selection from qwen to openai while Gemini is still loading.
    await act(async () => root.render(
      <Harness gateway={gateway} providerIds={["qwen", "openai", GEMINI_ID]} revision={1} primaryProviderId="openai" />,
    ));

    // Must not re-fetch or cancel the in-flight Gemini request.
    expect(fetchLlmProviderModels).toHaveBeenCalledTimes(3);

    await act(async () => {
      geminiDeferred.resolve({ providerId: GEMINI_ID, models: geminiModels });
      await geminiDeferred.promise;
    });

    expect(latest.modelsByProvider[GEMINI_ID]).toEqual(geminiModels);
    expect(latest.loadingProviders[GEMINI_ID]).toBe(false);
    expect(readCachedLlmModels(GEMINI_ID)).toEqual(geminiModels);
  });

  it("isolates provider failures and preserves cached Gemini models if background refresh fails or returns empty", async () => {
    cacheLlmModels(GEMINI_ID, geminiModels);
    const onPrimaryError = vi.fn();
    const fetchLlmProviderModels = vi.fn(async (providerId: LlmProviderId): Promise<LlmProviderModels> => {
      if (providerId === "qwen") throw new Error("DashScope 503");
      if (providerId === GEMINI_ID) return { providerId: GEMINI_ID, models: [] };
      return { providerId: "openai", models: openAiModels };
    });
    const gateway: LlmProviderModelsGateway = { fetchLlmProviderModels };

    await act(async () => root.render(
      <Harness
        gateway={gateway}
        providerIds={["qwen", "openai", GEMINI_ID]}
        revision={1}
        primaryProviderId="qwen"
        onPrimaryError={onPrimaryError}
      />,
    ));

    expect(latest.modelsByProvider.openai).toEqual(openAiModels);
    // Cached Gemini models survive an empty background response.
    expect(latest.modelsByProvider[GEMINI_ID]).toEqual(geminiModels);
    expect(readCachedLlmModels(GEMINI_ID)).toEqual(geminiModels);
    expect(latest.loadingProviders.qwen).toBe(false);
    expect(onPrimaryError).toHaveBeenCalledWith("qwen", "DashScope 503");
  });

  it("reacts immediately to shared catalog cache updates and prunes disabled providers", async () => {
    const pendingGemini = createDeferred<LlmProviderModels>();
    const gateway: LlmProviderModelsGateway = {
      fetchLlmProviderModels: vi.fn((providerId: LlmProviderId) => {
        if (providerId === GEMINI_ID) return pendingGemini.promise;
        return Promise.resolve({ providerId: "qwen", models: qwenModels });
      }),
    };

    await act(async () => root.render(
      <Harness gateway={gateway} providerIds={["qwen", GEMINI_ID]} revision={1} primaryProviderId="qwen" />,
    ));
    expect(latest.loadingProviders[GEMINI_ID]).toBe(true);

    // Settings refreshes Gemini and writes into the shared cache while chat's own fetch is still pending.
    await act(async () => {
      cacheLlmModels(GEMINI_ID, geminiModels);
    });
    expect(latest.modelsByProvider[GEMINI_ID]).toEqual(geminiModels);
    expect(latest.loadingProviders[GEMINI_ID]).toBe(false);

    // Clearing cache removes cached provider models immediately.
    await act(async () => {
      removeCachedLlmModels(GEMINI_ID);
    });
    expect(latest.modelsByProvider[GEMINI_ID]).toBeUndefined();

    // Disabling Gemini prunes it from both state maps.
    await act(async () => root.render(
      <Harness gateway={gateway} providerIds={["qwen"]} revision={2} primaryProviderId="qwen" />,
    ));
    expect(GEMINI_ID in latest.modelsByProvider).toBe(false);
    expect(GEMINI_ID in latest.loadingProviders).toBe(false);
  });

  it("makes Gemini models immediately searchable in chat after saving & refreshing in settings, and preserves them across app restart", async () => {
    let geminiCredentialConfigured = false;
    let geminiEnabled = false;
    const makeConfig = (): LlmConfiguration => ({
      providers: [
        {
          providerId: "qwen",
          displayName: "Qwen",
          authMode: "api-key",
          protocol: "openai-compatible",
          modelKinds: ["text", "embedding", "vision"],
          defaultBaseUrls: ["https://dashscope.aliyuncs.com/compatible-mode/v1"],
          baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
          usesDefaultBaseUrl: true,
          enabled: true,
          timeoutMs: 60_000,
          credentialConfigured: true,
          credentialMask: "••••1111",
        },
        {
          providerId: GEMINI_ID,
          displayName: "Gemini API",
          authMode: "api-key",
          protocol: "openai-compatible",
          modelKinds: ["text", "embedding", "vision"],
          defaultBaseUrls: ["https://generativelanguage.googleapis.com/v1beta/openai"],
          baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
          usesDefaultBaseUrl: true,
          enabled: geminiEnabled,
          timeoutMs: 120_000,
          credentialConfigured: geminiCredentialConfigured,
          ...(geminiCredentialConfigured ? { credentialMask: "••••9999" } : {}),
        },
      ],
      defaultModels: [
        { routeKind: "default", routeId: "text", label: "文本模型", modelKind: "text", selection: { providerId: "qwen", modelId: "qwen-max" } },
      ],
      useCases: [],
    });

    const gateway = {
      getLlmConfiguration: vi.fn(async () => makeConfig()),
      setCredential: vi.fn(async () => {
        geminiCredentialConfigured = true;
        return { providerId: GEMINI_ID, configured: true, maskedValue: "••••9999" };
      }),
      saveLlmProviderConfig: vi.fn(async (draft: ExtendedLlmProviderConfigDraft) => {
        if (draft.providerId === "gemini") geminiEnabled = draft.enabled;
        return makeConfig();
      }),
      fetchLlmProviderModels: vi.fn(async (providerId: LlmProviderId): Promise<LlmProviderModels> => (
        providerId === GEMINI_ID
          ? { providerId: GEMINI_ID, models: geminiModels }
          : { providerId: "qwen", models: qwenModels }
      )),
    } as unknown as AiAssistanceGateway;

    let searchableIds: string[] = [];
    function ChatConsumer({ gw }: { readonly gw: AiAssistanceGateway }): null {
      const [config, setConfig] = useState<LlmConfiguration | undefined>(undefined);
      const [revision, setRevision] = useState(0);
      useEffect(() => {
        const reload = (): void => {
          void gw.getLlmConfiguration().then((next) => {
            setConfig(next);
            setRevision((rev) => rev + 1);
          });
        };
        reload();
        window.addEventListener(LLM_CONFIGURATION_CHANGED_EVENT, reload);
        return () => window.removeEventListener(LLM_CONFIGURATION_CHANGED_EVENT, reload);
      }, [gw]);
      const readyIds = useMemo(
        () => (config?.providers ?? []).filter((p) => p.modelKinds.includes("text") && providerReady(p)).map((p) => p.providerId),
        [config],
      );
      const { modelsByProvider } = useLlmProviderModels({ gateway: gw, providerIds: readyIds, revision });
      searchableIds = readyIds.flatMap((id) => (modelsByProvider[id] ?? []).map((m) => m.id));
      return null;
    }

    await act(async () => root.render(
      <>
        <ChatConsumer gw={gateway} />
        <AiProviderSettings desktopAvailable gateway={gateway} onClose={() => undefined} />
      </>,
    ));
    await act(async () => undefined);

    // Before configuring Gemini, only Qwen is searchable.
    expect(searchableIds.filter((id) => id.includes("gemini"))).toEqual([]);

    // Configure Gemini API key in Settings and save, then click "刷新模型列表" on the Gemini panel.
    const geminiPanel = [...document.body.querySelectorAll<HTMLElement>(".api-provider-panel")]
      .find((panel) => panel.querySelector("h3")?.textContent === "Gemini API")!;
    const keyInput = geminiPanel.querySelector<HTMLInputElement>('.api-key-control input[type="password"]')!;
    await act(async () => {
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setValue?.call(keyInput, "AIza-test-key-9999");
      keyInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const saveBtn = [...geminiPanel.querySelectorAll("button")].find((btn) => btn.textContent?.includes("保存 Provider"))!;
    await act(async () => saveBtn.click());
    const refreshBtn = [...geminiPanel.querySelectorAll("button")].find((btn) => btn.textContent?.includes("刷新模型列表"))!;
    await act(async () => refreshBtn.click());

    // Immediately searchable in chat without restarting!
    expect(searchableIds.filter((id) => id.includes("gemini"))).toEqual([
      "gemini-4-hydrogen",
      "gemini-2.5-pro",
    ]);

    // Simulate full app restart: unmount and remount a fresh ChatConsumer with the same persisted DB state & storage.
    await act(async () => root.unmount());
    searchableIds = [];
    root = createRoot(container);
    await act(async () => root.render(<ChatConsumer gw={gateway} />));
    await act(async () => undefined);

    expect(searchableIds.filter((id) => id.includes("gemini"))).toEqual([
      "gemini-4-hydrogen",
      "gemini-2.5-pro",
    ]);
  });

  it("reuses fresh persisted catalog across cold restart without refetching, and refetches when stale or revision > 1", async () => {
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1_700_000_000_000);
    try {
      cacheLlmModels(GEMINI_ID, geminiModels);
      expect(isCachedLlmModelsFresh(GEMINI_ID)).toBe(true);

      // Fresh persisted cache on cold restart (brand new gateway, revision = 1) -> zero fetch!
      const coldFetch = vi.fn(async (providerId: LlmProviderId): Promise<LlmProviderModels> => ({
        providerId,
        models: geminiModels,
      }));
      await act(async () => root.render(
        <Harness gateway={{ fetchLlmProviderModels: coldFetch }} providerIds={[GEMINI_ID]} revision={1} primaryProviderId={GEMINI_ID} />,
      ));
      expect(latest.modelsByProvider[GEMINI_ID]).toEqual(geminiModels);
      expect(latest.loadingProviders[GEMINI_ID]).toBe(false);
      expect(coldFetch).not.toHaveBeenCalled();

      // Explicit refresh (revision > 1) forces a real fetch.
      await act(async () => root.render(
        <Harness gateway={{ fetchLlmProviderModels: coldFetch }} providerIds={[GEMINI_ID]} revision={2} primaryProviderId={GEMINI_ID} />,
      ));
      expect(coldFetch).toHaveBeenCalledTimes(1);

      // Advance time past 6h TTL -> stale persisted cache triggers background refresh on new gateway.
      nowSpy.mockReturnValue(1_700_000_000_000 + LLM_MODEL_CATALOG_FRESH_TTL_MS + 1000);
      expect(isCachedLlmModelsFresh(GEMINI_ID)).toBe(false);
      const staleFetch = vi.fn(async (providerId: LlmProviderId): Promise<LlmProviderModels> => ({
        providerId,
        models: geminiModels,
      }));
      await act(async () => root.render(
        <Harness gateway={{ fetchLlmProviderModels: staleFetch }} providerIds={[GEMINI_ID]} revision={1} primaryProviderId={GEMINI_ID} />,
      ));
      expect(staleFetch).toHaveBeenCalledTimes(1);
    } finally {
      nowSpy.mockRestore();
    }
  });
});
