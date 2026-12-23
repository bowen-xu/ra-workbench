/** Shared workbench capability; implementation and lifecycle remain owned by Core. */
export type {
  DictionaryDownloadGateway,
  DictionaryDownloadState,
  DictionaryDownloadStatus,
} from "@research-assistant/core/dictionary";
export { getWordExplanationGateway } from "../services/wordExplanationGateway";
export {
  createDictionaryGateway,
  createUserDictionaryGateway,
  getUserDictionaryGateway,
} from "../services/dictionaryGateway";
export { getDictionaryDownloadGateway } from "../services/dictionaryDownloadCoordinator";
export { DictionaryLookup } from "../features/dictionary/DictionaryLookup";
export { WordContextExplanation } from "../features/dictionary/WordContextExplanation";
export { getWordExplanationStore } from "../services/wordExplanationStore";
