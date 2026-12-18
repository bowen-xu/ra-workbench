// @vitest-environment happy-dom

import { beforeEach, describe, expect, it, vi } from "vitest";

import { LLM_MODEL_CATALOG_CHANGED_EVENT, type LlmModelCatalogChangedDetail } from "./llmConfigurationEvents";
import {
  cacheLlmModels,
  readAllCachedLlmModels,
  readCachedLlmModels,
  removeCachedLlmModels,
} from "./llmModelCatalogCache";

const models = [{
  id: "gpt-test",
  displayName: "GPT Test",
  description: "Test model",
  isDefault: true,
  defaultReasoningEffort: "medium" as const,
  supportedReasoningEfforts: ["low", "medium"] as const,
}];

function installMemoryLocalStorage(): void {
  const values = new Map<string, string>();
  Object.defineProperty(window, "localStorage", {
    configurable: true,
    value: {
      clear: () => values.clear(),
      getItem: (key: string) => values.get(key) ?? null,
      key: (index: number) => [...values.keys()][index] ?? null,
      get length() { return values.size; },
      removeItem: (key: string) => values.delete(key),
      setItem: (key: string, value: string) => values.set(key, value),
    } satisfies Storage,
  });
}

describe("LLM model catalog cache", () => {
  beforeEach(() => installMemoryLocalStorage());

  it("persists one provider catalog until explicitly removed", () => {
    cacheLlmModels("deepseek", models);

    expect(readCachedLlmModels("deepseek")).toEqual(models);
    expect(readAllCachedLlmModels().deepseek).toEqual(models);

    removeCachedLlmModels("deepseek");
    expect(readCachedLlmModels("deepseek")).toBeUndefined();
  });

  it("ignores malformed persisted data", () => {
    window.localStorage.setItem("research-assistant:llm-model-catalog:v1", JSON.stringify({
      schemaVersion: 1,
      providers: { openai: { models: [{ id: 7 }], refreshedAt: "invalid" } },
    }));

    expect(readAllCachedLlmModels()).toEqual({});
  });

  it("ignores the old account-agnostic ChatGPT cache and delegates caching to native", () => {
    const legacy = ["Sol", "Terra", "Luna"].map(name => ({ ...models[0],
      id: `gpt-5.6-${name.toLowerCase()}`, displayName: `GPT-5.6-${name}` }));
    window.localStorage.setItem("research-assistant:llm-model-catalog:v2", JSON.stringify({
      schemaVersion: 2, providers: { openai: { models: legacy, refreshedAt: "2026-10-09T00:00:00Z" } },
    }));
    expect(readCachedLlmModels("openai")).toBeUndefined();
    cacheLlmModels("openai", models);
    expect(readAllCachedLlmModels().openai).toBeUndefined();
  });

  it("persists Gemini models and announces catalog updates on write and removal", () => {
    const geminiProviderId = "gemini" as unknown as Parameters<typeof cacheLlmModels>[0];
    const geminiModels = [{
      id: "gemini-4-hydrogen",
      displayName: "Gemini 4 Hydrogen",
      description: "Gemini reasoning model",
      isDefault: false,
      defaultReasoningEffort: "medium" as const,
      supportedReasoningEfforts: ["low", "medium", "high", "xhigh"] as const,
      contextWindowTokens: 1_048_576,
      contextWindowSource: "provider_catalog" as const,
    }];
    const observed: Array<string | undefined> = [];
    const listener = (event: Event): void => {
      observed.push((event as CustomEvent<LlmModelCatalogChangedDetail>).detail?.providerId);
    };
    window.addEventListener(LLM_MODEL_CATALOG_CHANGED_EVENT, listener);
    try {
      cacheLlmModels(geminiProviderId, geminiModels);
      expect(readCachedLlmModels(geminiProviderId)).toEqual(geminiModels);
      expect(observed).toEqual(["gemini"]);

      removeCachedLlmModels(geminiProviderId);
      expect(readCachedLlmModels(geminiProviderId)).toBeUndefined();
      expect(observed).toEqual(["gemini", "gemini"]);

      // Removing a provider that is not cached should not emit a redundant event.
      removeCachedLlmModels(geminiProviderId);
      expect(observed).toEqual(["gemini", "gemini"]);
    } finally {
      window.removeEventListener(LLM_MODEL_CATALOG_CHANGED_EVENT, listener);
    }
  });
});
