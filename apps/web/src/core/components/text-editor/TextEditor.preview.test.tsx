// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { EditorView } from "@codemirror/view";
import { undo } from "@codemirror/commands";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TextEditor, type TextEditorProps } from "./TextEditor";
import { MarkdownRenderQueue } from "../../features/agent/markdown/MarkdownRenderQueue";

let container: HTMLDivElement, root: ReturnType<typeof createRoot>;
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); container = document.createElement("div"); document.body.append(container); root = createRoot(container); });
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); });
const props = { documentId: "draft", path: "notes/draft.md", value: "# 标题\n\n正文", onChange: () => {} };
/** The worker transport answers in a microtask; a macrotask tick inside act lets that reply commit. */
async function render(overrides: Partial<TextEditorProps> = {}, rendered = false): Promise<void> {
  await act(async () => { root.render(<TextEditor {...props} {...overrides} />); if (rendered) await new Promise(resolve => setTimeout(resolve, 0)); });
}
function view(): EditorView { return EditorView.findFromDOM(container.querySelector<HTMLElement>(".cm-editor")!)!; }
const toggle = () => container.querySelector<HTMLButtonElement>('button[aria-label="预览 Markdown"], button[aria-label="显示源文件"]');
const search = () => container.querySelector<HTMLButtonElement>('button[aria-label="查找文本"]')!;
const surface = () => container.querySelector<HTMLElement>(".text-editor-surface")!;
const preview = () => container.querySelector<HTMLElement>(".text-document-preview");

it("offers the rendered view for Markdown documents only, directly left of the search button", async () => {
  await render({ path: "notes/draft.txt" }); expect(toggle()).toBeNull();
  await render({ path: "notes/draft.mdx" }); expect(toggle()).toBeNull();
  await render(); expect(toggle()).not.toBeNull();
  expect(toggle()!.compareDocumentPosition(search()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(toggle()!.closest(".text-editor-toolbar-actions")).not.toBeNull();
  // Embedded prose has no document chrome and therefore no view switch.
  await render({ presentation: "prose" }); expect(toggle()).toBeNull(); expect(container.querySelector(".text-editor-toolbar")).toBeNull();
});

it("switches between the source and the rendered view without replacing the source editor", async () => {
  await render();
  const mounted = view();
  await act(async () => mounted.dispatch({ changes: { from: 0, insert: "草稿 " }, userEvent: "input.type" }));
  await act(async () => toggle()!.click()); await render({}, true);
  expect(preview()?.querySelector("h1")?.textContent).toBe("标题");
  expect(surface().hasAttribute("hidden")).toBe(true);
  expect(search().disabled).toBe(true);
  expect(toggle()!.getAttribute("aria-label")).toBe("显示源文件");
  expect(view()).toBe(mounted);
  await act(async () => toggle()!.click());
  expect(preview()).toBeNull();
  expect(surface().hasAttribute("hidden")).toBe(false);
  expect(search().disabled).toBe(false);
  expect(toggle()!.getAttribute("aria-label")).toBe("预览 Markdown");
  // Hiding is all the source view went through: its text and undo history are intact.
  expect(view()).toBe(mounted);
  expect(mounted.state.doc.toString()).toBe("草稿 # 标题\n\n正文");
  await act(async () => { expect(undo(mounted)).toBe(true); });
  expect(mounted.state.doc.toString()).toBe("# 标题\n\n正文");
});

it("shows later document text in the rendered view", async () => {
  await render(); await act(async () => toggle()!.click());
  await render({ value: "# 定稿\n\n第二版", baseline: "# 标题\n\n正文" }, true);
  expect(preview()?.querySelector("h1")?.textContent).toBe("定稿");
  expect(preview()?.textContent).not.toContain("正文");
});

it("keeps the save shortcut while the rendered view is shown", async () => {
  const onSave = vi.fn();
  await render({ onSave }); await act(async () => toggle()!.click());
  await act(async () => preview()!.dispatchEvent(new KeyboardEvent("keydown", { key: "s", metaKey: true, bubbles: true, cancelable: true })));
  expect(onSave).toHaveBeenCalledTimes(1);
});

it("keeps the rendered view and selects the cited range in it when a source location is requested", async () => {
  const focus = { token: {}, range: { startLine: 3, startColumn: 1, endLine: 3, endColumn: 2 }, onLocated: vi.fn(), onError: vi.fn() };
  await render({ active: true }); await act(async () => toggle()!.click()); await render({ active: true }, true);
  expect(preview()).not.toBeNull();
  // The page keeps its real selection object, which the editor also drives; what it holds is replaced.
  const page = document.getSelection()!;
  const report = Object.getOwnPropertyDescriptor(page, "getRangeAt");
  let located: Range | null = null;
  Object.defineProperty(page, "rangeCount", { configurable: true, get: () => (located ? 1 : 0) });
  Object.defineProperty(page, "getRangeAt", { configurable: true, writable: true, value: () => located });
  Object.defineProperty(page, "addRange", { configurable: true, writable: true, value: (range: Range) => { located = range; } });
  vi.spyOn(Range.prototype, "getClientRects").mockReturnValue([new DOMRect(40, 120, 60, 20)] as unknown as DOMRectList);
  try {
    await render({ active: true, focusRequest: focus });
    // The view stays as it is; the cited range is selected in the rendered text.
    expect(preview()).not.toBeNull();
    expect(toggle()!.getAttribute("aria-label")).toBe("显示源文件");
    expect(focus.onError).not.toHaveBeenCalled();
    expect(focus.onLocated).toHaveBeenCalledTimes(1);
    expect(located!.toString()).toBe("正文");
    // Returning to the source view afterwards does not answer the same request again.
    await act(async () => toggle()!.click());
    expect(focus.onLocated).toHaveBeenCalledTimes(1);
    expect(view().state.sliceDoc(view().state.selection.main.from, view().state.selection.main.to)).toBe("");
  } finally {
    vi.restoreAllMocks();
    for (const name of ["rangeCount", "getRangeAt", "addRange"]) {
      if (name === "getRangeAt" && report) Object.defineProperty(page, name, report); else delete (page as unknown as Record<string, unknown>)[name];
    }
  }
});

it("does not answer again in the rendered view a request that the source view answered before", async () => {
  const focus = { token: {}, range: { startLine: 3, startColumn: 1, endLine: 3, endColumn: 2 }, onLocated: vi.fn(), onError: vi.fn() };
  await render({ active: true, focusRequest: focus });
  expect(focus.onLocated).toHaveBeenCalledTimes(1);
  expect(view().state.sliceDoc(view().state.selection.main.from, view().state.selection.main.to)).toBe("正文");
  const addRange = vi.spyOn(document.getSelection()!, "addRange");
  try {
    // The request stays with the document; showing the rendered view later is not a new request.
    await act(async () => toggle()!.click()); await render({ active: true, focusRequest: focus }, true);
    expect(preview()?.querySelector("h1")?.textContent).toBe("标题");
    expect(focus.onLocated).toHaveBeenCalledTimes(1);
    expect(addRange).not.toHaveBeenCalled();
    expect(preview()!.scrollTop).toBe(0);
  } finally { addRange.mockRestore(); }
});

it("answers in the source view a request that the rendered view had not answered when the reader left it", async () => {
  const focus = { token: {}, range: { startLine: 3, startColumn: 1, endLine: 3, endColumn: 2 }, onLocated: vi.fn(), onError: vi.fn() };
  await render({ active: true });
  // The worker's answer is held back, as it still is on its way when a reader switches view just after the text changed.
  const connect = MarkdownRenderQueue.prototype.connect;
  const held: (() => void)[] = [];
  const delivery = vi.spyOn(MarkdownRenderQueue.prototype, "connect").mockImplementation(function (this: MarkdownRenderQueue, receive) {
    return connect.call(this, next => { held.push(() => receive(next)); });
  });
  try {
    // A browser delivers selectionchange in a task of its own; the test DOM fires it while the editor is still setting its selection.
    const changes: Event[] = [];
    const dispatchEvent = document.dispatchEvent.bind(document);
    const events = vi.spyOn(document, "dispatchEvent").mockImplementation(event => {
      if (event.type !== "selectionchange") return dispatchEvent(event);
      changes.push(event); return false;
    });
    await act(async () => toggle()!.click());
    await render({ active: true, focusRequest: focus });
    expect(preview()?.textContent).not.toContain("正文");
    expect(focus.onLocated).not.toHaveBeenCalled();
    await act(async () => toggle()!.click());
    expect(preview()).toBeNull();
    // Nothing was lost with the rendered view: the source view answers the same request, where the text now is.
    await render({ active: true, focusRequest: focus });
    await act(async () => { for (const event of changes.splice(0)) dispatchEvent(event); });
    expect(focus.onLocated).toHaveBeenCalledTimes(1);
    expect(focus.onError).not.toHaveBeenCalled();
    expect(view().state.sliceDoc(view().state.selection.main.from, view().state.selection.main.to)).toBe("正文");
  } finally { vi.restoreAllMocks(); }
});

it("shows another document in the source view", async () => {
  await render(); await act(async () => toggle()!.click());
  expect(preview()).not.toBeNull();
  await render({ documentId: "other", path: "notes/other.md" });
  expect(preview()).toBeNull();
  expect(toggle()!.getAttribute("aria-label")).toBe("预览 Markdown");
});

it("offers Ask-AI over a selection in the rendered view, and only there", async () => {
  const source = "source://notes/draft.md";
  await render({ source }); await act(async () => toggle()!.click()); await render({ source }, true);
  expect(preview()?.querySelector("h1")?.textContent).toBe("标题");
  // The preview's text runs name their raw offsets; the document's address reaches the annotation entry point.
  const walker = document.createTreeWalker(preview()!.querySelector("p")!, NodeFilter.SHOW_TEXT);
  const body = walker.nextNode() as Text;
  expect(body.data).toBe("正文");
  const range = document.createRange(); range.setStart(body, 0); range.setEnd(body, 2);
  // The page keeps its real selection object, which the editor also drives; only the reported range is replaced.
  const page = document.getSelection()!;
  const report = Object.getOwnPropertyDescriptor(page, "getRangeAt");
  Object.defineProperty(page, "rangeCount", { configurable: true, get: () => 1 });
  Object.defineProperty(page, "getRangeAt", { configurable: true, writable: true, value: () => range });
  const reportSelection = vi.spyOn(document, "getSelection").mockReturnValue(page);
  vi.spyOn(Range.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(40, 60, 80, 20));
  try {
    await act(async () => { document.dispatchEvent(new Event("selectionchange")); });
    expect(document.querySelector('button[aria-label="问AI"]')).not.toBeNull();
    await act(async () => toggle()!.click());
    expect(preview()).toBeNull();
    // Back in the source view the same page selection is not a selection of the editor.
    expect(document.querySelector('button[aria-label="问AI"]')).toBeNull();
  } finally {
    reportSelection.mockRestore();
    for (const name of ["rangeCount", "getRangeAt"]) {
      if (name === "getRangeAt" && report) Object.defineProperty(page, name, report); else delete (page as unknown as Record<string, unknown>)[name];
    }
    vi.restoreAllMocks();
  }
});

