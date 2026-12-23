import { defaultKeymap, history, historyField, historyKeymap } from "@codemirror/commands";
import { search, searchKeymap } from "@codemirror/search";
import { EditorState, type Extension } from "@codemirror/state";
import { drawSelection, keymap, type EditorView, type KeyBinding, type Panel } from "@codemirror/view";
import { editorSearchScope } from "./editorSearchBehavior";
import { createEditorSearchPanel } from "./editorSearchPanel";

export interface BaseCodeEditorExtensionOptions {
  /** Retained state whose native undo history should be restored. */
  readonly retainedState?: EditorState;
  /** Optional custom search panel factory; defaults to the shared host search panel. */
  readonly createSearchPanel?: (view: EditorView) => Panel;
  /** Additional keybindings inserted before the shared default/history/search bindings. */
  readonly keymapBefore?: readonly KeyBinding[];
  /** Additional keybindings appended after the shared default/history/search bindings. */
  readonly keymapAfter?: readonly KeyBinding[];
}

const SHARED_EDITOR_PHRASES: Readonly<Record<string, string>> = {
  Find: "查找",
  Replace: "替换为",
  next: "下一处",
  previous: "上一处",
  all: "全选匹配",
  "match case": "区分大小写",
  regexp: "正则表达式",
  "by word": "全字匹配",
  replace: "替换",
  "replace all": "全部替换",
  close: "关闭查找",
};

/**
 * Shared CodeMirror base extensions used by both the Core generic text editor
 * and plugin code editors (e.g. writing LaTeX/BibTeX editor).
 *
 * Intentionally omits `highlightSelectionMatches()` so selecting text never
 * auto-highlights other identical occurrences across the document.
 */
export function createBaseCodeEditorExtensions(options: BaseCodeEditorExtensionOptions = {}): Extension {
  const retained = options.retainedState;
  const panelFactory = options.createSearchPanel ?? createEditorSearchPanel;
  return [
    history(),
    drawSelection(),
    ...(retained ? [historyField.init(() => retained.field(historyField))] : []),
    EditorState.phrases.of(SHARED_EDITOR_PHRASES),
    editorSearchScope,
    search({ createPanel: panelFactory, literal: true }),
    keymap.of([
      ...(options.keymapBefore ?? []),
      ...defaultKeymap,
      ...searchKeymap,
      ...historyKeymap,
      ...(options.keymapAfter ?? []),
    ]),
  ];
}
