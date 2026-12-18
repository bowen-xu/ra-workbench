import type { LlmProviderId } from "@research-assistant/core/ai";

export const LLM_CONFIGURATION_CHANGED_EVENT = "research-assistant:llm-configuration-changed";
export const LLM_MODEL_CATALOG_CHANGED_EVENT = "research-assistant:llm-model-catalog-changed";

export interface LlmModelCatalogChangedDetail {
  readonly providerId?: LlmProviderId;
}

export function announceLlmConfigurationChanged(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(LLM_CONFIGURATION_CHANGED_EVENT));
}

export function announceLlmModelCatalogChanged(providerId?: LlmProviderId): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<LlmModelCatalogChangedDetail>(LLM_MODEL_CATALOG_CHANGED_EVENT, {
      detail: providerId === undefined ? {} : { providerId },
    }),
  );
}
