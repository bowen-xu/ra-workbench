/** Configuration changes are Core-owned and do not load model-picker UI. */
export {
  LLM_CONFIGURATION_CHANGED_EVENT,
  LLM_MODEL_CATALOG_CHANGED_EVENT,
  announceLlmConfigurationChanged,
  announceLlmModelCatalogChanged,
  type LlmModelCatalogChangedDetail,
} from "../features/models/llmConfigurationEvents";
