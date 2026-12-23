/** Shared workbench capability; implementation and lifecycle remain owned by Core. */
export { getWordExplanationGateway } from "../services/wordExplanationGateway";
export {
  createDictionaryGateway,
  createUserDictionaryGateway,
  getUserDictionaryGateway,
} from "../services/dictionaryGateway";
export { DictionaryLookup } from "../features/dictionary/DictionaryLookup";
export { WordContextExplanation } from "../features/dictionary/WordContextExplanation";
export { getWordExplanationStore } from "../services/wordExplanationStore";
