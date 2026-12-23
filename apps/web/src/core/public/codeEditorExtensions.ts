/** Existing composable code-editor extensions. This entry never creates a
 * document project, starts a compiler or takes ownership of saving a document. */
export {
  createBaseCodeEditorExtensions,
  type BaseCodeEditorExtensionOptions,
} from "../components/text-editor/baseCodeEditorExtensions";
export { editorSearchScope } from "../components/text-editor/editorSearchBehavior";
export { createEditorSearchPanel } from "../components/text-editor/editorSearchPanel";
export { latexLanguage } from "../components/text-editor/latexLanguage";
export { virtualCompletion } from "../components/text-editor/virtualCompletion";
export { codeHighlightTokens } from "../components/block-editor/codeBlockSyntax";
