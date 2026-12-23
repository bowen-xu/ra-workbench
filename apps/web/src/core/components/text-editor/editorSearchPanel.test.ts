// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { EditorView } from "@codemirror/view";
import { openSearchPanel, closeSearchPanel } from "@codemirror/search";
import { undo } from "@codemirror/commands";
import { EditorSelection } from "@codemirror/state";
import { createTextEditorState } from "./textEditorState";
let view: EditorView;
afterEach(() => { view?.destroy(); document.body.replaceChildren(); });
function setup(content: string, selection?: { from: number; to: number }, readOnly = false) {
  const host = document.createElement("div"); document.body.append(host);
  view = new EditorView({ parent: host, state: createTextEditorState({ content, path: "test.md", readOnly, onChange: () => {} }) });
  if (selection) view.dispatch({ selection: EditorSelection.range(selection.from, selection.to) });
  openSearchPanel(view);
}
function button(label: string) { return document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!; }
function field(label: string) { return document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!; }
function type(label: string, value: string) { const input = field(label); input.value = value; input.dispatchEvent(new Event("input", { bubbles: true })); }
/** Simulate real browser single-keystroke insertion at the current input selection range. */
function typeChar(input: HTMLInputElement, ch: string) {
  const start = input.selectionStart ?? input.value.length;
  const end = input.selectionEnd ?? input.value.length;
  const next = input.value.slice(0, start) + ch + input.value.slice(end);
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, next);
  const caret = start + ch.length;
  input.setSelectionRange(caret, caret);
  input.dispatchEvent(new InputEvent("input", { bubbles: true, data: ch, inputType: "insertText" }));
}
function key(label: string, key: string, options = {}) { field(label).dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options })); }
const status = () => document.querySelector(".editor-search-status")?.textContent;
it("uses shared hints while retaining native search buttons and their commands", async () => {
  setup("cat cat");
  const expand = button("展开替换");
  expect(document.querySelector('.text-search-panel [title]')).toBeNull();
  expand.dispatchEvent(new MouseEvent("mouseover", {bubbles: true}));
  expand.dispatchEvent(new MouseEvent("mousemove", {bubbles: true}));
  await vi.waitFor(() => expect(document.querySelector('[role="tooltip"]')?.textContent).toBe("展开替换"));
  expand.click();
  expect(button("收起替换")).toBe(expand);
  expect(document.querySelector<HTMLElement>('.editor-search-replace-row')?.hidden).toBe(false);
  type("查找内容", "cat");
  type("替换为", "dog");
  button("全部替换").click();
  expect(view.state.doc.toString()).toBe("dog dog");
});
it("shows active match, wraps navigation, and recalls history", async () => {
  setup("cat dog cat"); type("查找内容", "cat"); expect(status()).toBe("1 / 2");
  key("查找内容", "Enter"); expect(status()).toBe("2 / 2");
  key("查找内容", "Enter"); expect(status()).toBe("1 / 2");
  key("查找内容", "Enter", { shiftKey: true }); expect(status()).toBe("2 / 2");
  type("查找内容", "dog"); key("查找内容", "Enter");
  closeSearchPanel(view);
  await new Promise(resolve => setTimeout(resolve, 0));
  openSearchPanel(view); type("查找内容", "draft");
  key("查找内容", "ArrowUp"); expect(field("查找内容").value).toBe("dog");
  key("查找内容", "ArrowDown"); expect(field("查找内容").value).toBe("draft");
});
it("freezes selection scope, replaces only inside it, and supports undo", () => {
  setup("cat cat outside cat", { from: 0, to: 7 }); button("在选区中查找").click();
  type("查找内容", "cat"); expect(status()).toBe("1 / 2");
  button("展开替换").click(); type("替换为", "longer");
  key("替换为", "Enter", { metaKey: true });
  expect(view.state.doc.toString()).toBe("longer longer outside cat");
  expect(undo(view)).toBe(true); expect(view.state.doc.toString()).toBe("cat cat outside cat");
});
it("preserves upper, lower and title case and handles regex capture replacement", () => {
  setup("CAT cat Cat cAt"); type("查找内容", "cat"); button("展开替换").click();
  type("替换为", "dog"); button("保留大小写").click(); key("替换为", "Enter", { ctrlKey: true });
  expect(view.state.doc.toString()).toBe("DOG dog Dog dog"); expect(undo(view)).toBe(true);
  type("查找内容", "(c)(at)"); button("正则表达式").click(); type("替换为", "$2$1"); button("全部替换").click();
  expect(view.state.doc.toString()).toBe("ATC atc atC Atc");
});
it("uses replacement Enter, blocks invalid patterns and readonly replacement, and ignores IME Enter", async () => {
  setup("one one");
  expect(document.querySelector(".editor-search-bar")?.getAttribute("data-has-status")).toBe("false");
  expect(document.querySelector<HTMLElement>(".editor-search-status")?.hidden).toBe(true);
  type("查找内容", "one"); button("展开替换").click(); type("替换为", "two");
  key("替换为", "Enter", { isComposing: true }); expect(view.state.doc.toString()).toBe("one one");
  key("替换为", "Enter"); expect(view.state.doc.toString()).toBe("two one");
  button("正则表达式").click(); type("查找内容", "[");
  const invalidStatus = document.querySelector<HTMLElement>('.editor-search-status[role="status"]')!;
  expect(invalidStatus.hidden).toBe(false);
  expect(invalidStatus.textContent).toBe("");
  expect(invalidStatus.getAttribute("aria-label")).toBe("正则表达式无效");
  expect(invalidStatus.dataset.statusMode).toBe("icon");
  expect(invalidStatus.querySelector("svg")).not.toBeNull();
  invalidStatus.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  invalidStatus.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
  await vi.waitFor(() => expect(document.querySelector('[role="tooltip"]')?.textContent).toBe("正则表达式无效"));
  expect(button("全部替换").disabled).toBe(true);
  view.destroy(); document.body.replaceChildren(); setup("one", undefined, true);
  expect(button("展开替换").disabled).toBe(true); type("查找内容", "one"); expect(button("替换").disabled).toBe(true);
});
it("supports option shortcuts and maps selection scope through replacements", () => {
  setup("cat CAT cat", { from: 0, to: 7 }); button("在选区中查找").click(); type("查找内容", "cat");
  key("查找内容", "c", { altKey: true, metaKey: true }); expect(button("区分大小写").getAttribute("aria-pressed")).toBe("true");
  expect(status()).toBe("1 / 1");
  button("展开替换").click(); type("替换为", "longer"); button("全部替换").click();
  expect(view.state.doc.toString()).toBe("longer CAT cat");
  type("查找内容", "CAT"); expect(status()).toBe("1 / 1"); button("全部替换").click();
  expect(view.state.doc.toString()).toBe("longer longer cat");
});

it("keeps caret uncollapsed/unselected across sequential character input, navigation, and option toggles while selecting on Cmd/Ctrl+F", async () => {
  setup("cat dog cat cats");
  await Promise.resolve();
  const searchInput = field("查找内容");
  expect(document.activeElement).toBe(searchInput);
  expect(searchInput.selectionStart).toBe(0);
  expect(searchInput.selectionEnd).toBe(0);

  // Type "c", "a", "t" one character at a time while focused in the search input.
  // Before the fix, @codemirror/search findNext() called input.select() after every character,
  // causing "a" to overwrite "c" and "t" to overwrite "a".
  typeChar(searchInput, "c");
  expect(searchInput.value).toBe("c");
  expect(searchInput.selectionStart).toBe(1);
  expect(searchInput.selectionEnd).toBe(1);
  expect(view.state.selection.main.from).toBe(0);
  expect(view.state.selection.main.to).toBe(1);

  typeChar(searchInput, "a");
  expect(searchInput.value).toBe("ca");
  expect(searchInput.selectionStart).toBe(2);
  expect(searchInput.selectionEnd).toBe(2);
  // Standard incremental search stays anchored on the first match instead of jumping past it.
  expect(view.state.selection.main.from).toBe(0);
  expect(view.state.selection.main.to).toBe(2);

  typeChar(searchInput, "t");
  expect(searchInput.value).toBe("cat");
  expect(searchInput.selectionStart).toBe(3);
  expect(searchInput.selectionEnd).toBe(3);
  expect(view.state.selection.main.from).toBe(0);
  expect(view.state.selection.main.to).toBe(3);
  expect(status()).toBe("1 / 3");

  // Explicit navigation (Enter, Shift+Enter, F3) and option shortcuts must not select-all the input.
  key("查找内容", "Enter");
  expect(status()).toBe("2 / 3");
  expect(searchInput.selectionStart).toBe(3);
  expect(searchInput.selectionEnd).toBe(3);

  key("查找内容", "F3");
  expect(status()).toBe("3 / 3");
  expect(searchInput.selectionStart).toBe(3);
  expect(searchInput.selectionEnd).toBe(3);

  key("查找内容", "c", { altKey: true, metaKey: true });
  expect(searchInput.selectionStart).toBe(3);
  expect(searchInput.selectionEnd).toBe(3);

  // Continuing to type appends "s" instead of overwriting "cat".
  typeChar(searchInput, "s");
  expect(searchInput.value).toBe("cats");
  expect(searchInput.selectionStart).toBe(4);
  expect(searchInput.selectionEnd).toBe(4);
  expect(status()).toBe("1 / 1");

  // Intentional Mod+F while inside the search panel selects the entire query for replacement.
  const isMac = /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent);
  key("查找内容", "f", isMac ? { metaKey: true } : { ctrlKey: true });
  expect(document.activeElement).toBe(searchInput);
  expect(searchInput.selectionStart).toBe(0);
  expect(searchInput.selectionEnd).toBe(4);

  // Moving focus out of the search input and calling openSearchPanel selects the query as standard editors do.
  searchInput.blur();
  expect(document.activeElement).not.toBe(searchInput);
  openSearchPanel(view);
  expect(document.activeElement).toBe(searchInput);
  expect(searchInput.selectionStart).toBe(0);
  expect(searchInput.selectionEnd).toBe(4);

  // Typing after intentional Cmd/Ctrl+F replaces the selected query cleanly, then subsequent chars append.
  typeChar(searchInput, "d");
  typeChar(searchInput, "o");
  typeChar(searchInput, "g");
  expect(searchInput.value).toBe("dog");
  expect(searchInput.selectionStart).toBe(3);
  expect(searchInput.selectionEnd).toBe(3);
  expect(status()).toBe("1 / 1");

  // Closing and reopening with an existing query focuses and selects it on mount.
  // Blur first in happy-dom because closeSearchPanel's view.focus() + dispatch triggers
  // happy-dom's synchronous selectionchange inside EditorView.update.
  searchInput.blur();
  closeSearchPanel(view);
  await new Promise(resolve => setTimeout(resolve, 0));
  openSearchPanel(view);
  await Promise.resolve();
  const reopenedInput = field("查找内容");
  expect(document.activeElement).toBe(reopenedInput);
  expect(reopenedInput.value).toBe("dog");
  expect(reopenedInput.selectionStart).toBe(0);
  expect(reopenedInput.selectionEnd).toBe(3);
});
