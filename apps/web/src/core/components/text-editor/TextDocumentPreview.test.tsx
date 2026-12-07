// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { agentDraftFromInput, agentDraftInput, type AgentEvidenceInput } from "@research-assistant/core/agent";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TextDocumentPreview } from "./TextDocumentPreview";
import { SOURCE_NAVIGATION_EVENT, type SourceNavigationRequest } from "../../features/agent/sourceNavigation";
import { notify } from "../../services/notifications";
import { allowsAppTextSelection, APP_SELECTABLE_TEXT_SELECTOR } from "../../uiSelectionPolicy";
import type { MarkdownWorkerPort } from "../../features/agent/markdown/MarkdownRenderQueue";

vi.mock("../../features/agent/markdown/createMarkdownWorker", async () => {
  const { MarkdownCompiler } = await import("../../features/agent/markdown/compileMarkdown");
  return { createMarkdownWorker: () => {
    const compilers = new Map<number, InstanceType<typeof MarkdownCompiler>>();
    const port: MarkdownWorkerPort = {
      onmessage: null, onerror: null, onmessageerror: null,
      terminate() { compilers.clear(); },
      postMessage(request) {
        if (request.kind === "release") { compilers.delete(request.owner); return; }
        const compiler = compilers.get(request.owner) ?? new MarkdownCompiler();
        compilers.set(request.owner, compiler);
        const blocks = compiler.render(request.input);
        queueMicrotask(() => port.onmessage?.({data: {kind: "rendered", owner: request.owner, revision: request.revision, blocks}} as MessageEvent));
      },
    };
    return port;
  }};
});

const sendMock = vi.fn();
vi.mock("../../features/agent/AgentCanvasShell", () => ({ useAgentCanvasMessage: () => sendMock }));
vi.mock("../../services/notifications", async (original) => ({
  ...(await original<typeof import("../../services/notifications")>()),
  notify: {...(await original<typeof import("../../services/notifications")>()).notify, error: vi.fn(), info: vi.fn()},
}));

let container: HTMLDivElement, root: Root;
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); container = document.createElement("div"); document.body.append(container); root = createRoot(container); });
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks(); sendMock.mockReset(); });
/** The worker transport answers in a microtask; a macrotask tick inside act lets that reply commit. */
async function render(value: string, documentSource?: string, focusRequest?: React.ComponentProps<typeof TextDocumentPreview>["focusRequest"]): Promise<void> {
  await act(async () => { root.render(<TextDocumentPreview value={value} label="notes/draft.md" {...(documentSource !== undefined ? { documentSource } : {})} active {...(focusRequest ? {focusRequest} : {})} />); await new Promise(resolve => setTimeout(resolve, 0)); });
}
/** The page's one selection, which the test DOM does not keep across elements by itself. */
function pageSelection() {
  let current: Range | null = null;
  const page = {
    get rangeCount() { return current ? 1 : 0; },
    getRangeAt: (_index: number) => { if (current === null) throw new Error("the page has no selection"); return current; },
    removeAllRanges: () => { current = null; },
    addRange: (range: Range) => { current = range; },
  };
  vi.spyOn(document, "getSelection").mockReturnValue(page as unknown as Selection);
  vi.spyOn(Range.prototype, "getClientRects").mockReturnValue([new DOMRect(40, 120, 60, 20)] as unknown as DOMRectList);
  return page;
}
const preview = () => container.querySelector<HTMLElement>(".text-document-preview")!;
const run = (value: string) => {
  const walker = document.createTreeWalker(preview(), NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) if ((node as Text).data === value) return node as Text;
  throw new Error(`no text run ${JSON.stringify(value)}`);
};
/** The one text run that holds `part`, such as the content of a code block. */
function textContaining(part: string): Text {
  const walker = document.createTreeWalker(preview(), NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) if ((node as Text).data.includes(part)) return node as Text;
  throw new Error(`no text run containing ${JSON.stringify(part)}`);
}
/** Reports a pointer drag across the rendered text to the page, as the browser would. */
async function drag(start: Text, from: number, end: Text, to: number): Promise<void> {
  const range = document.createRange(); range.setStart(start, from); range.setEnd(end, to);
  vi.spyOn(document, "getSelection").mockReturnValue({ rangeCount: 1, getRangeAt: () => range } as unknown as Selection);
  // A laid-out selection has a rectangle; the test DOM has no layout.
  vi.spyOn(Range.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(40, 60, 80, 20));
  await act(async () => { document.dispatchEvent(new Event("selectionchange")); });
}
/** The chat draft validates the whole draft before storing anything. */
const validatingSend = vi.fn(async (_text: string, _resources: unknown, options?: { evidence?: readonly AgentEvidenceInput[] }) => {
  agentDraftFromInput("", agentDraftInput({ text: "", bindings: [], evidence: options?.evidence ?? [] }));
});

it("renders a document with the same grammar as the chat transcript", async () => {
  await render("# 标题\n\n正文 **粗体**\n\n- 一\n- 二\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n```js\nconst x = 1\n```\n\n行内 \\(a^2\\) 公式\n\n\\[\nE = mc^2\n\\]\n\n> 引用");
  expect(preview().getAttribute("aria-label")).toBe("预览 notes/draft.md");
  expect(preview().querySelector("h1")?.textContent).toBe("标题");
  expect(preview().querySelector("strong")?.textContent).toBe("粗体");
  expect(preview().querySelectorAll("li")).toHaveLength(2);
  expect(preview().querySelector("table")?.textContent).toBe("ab12");
  expect(preview().querySelector("pre code")?.textContent).toBe("const x = 1\n");
  // LaTeX keeps the chat's delimiters: \(…\) inline and \[…] displayed.
  const math = preview().querySelectorAll(".text-document-preview-math");
  expect(math).toHaveLength(2);
  expect(math[0]!.querySelector(".katex")).not.toBeNull();
  expect(math[1]!.hasAttribute("data-math-display")).toBe(true);
  expect(preview().querySelector("blockquote p")?.textContent).toBe("引用");
});

it("shows raw HTML as text and never as elements", async () => {
  await render('<img src=x onerror="alert(1)">\n\n<script>alert(2)</script>');
  expect(container.querySelector("img, script")).toBeNull();
  expect(preview().textContent).toContain('<img src=x onerror="alert(1)">');
  expect(preview().textContent).toContain("<script>alert(2)</script>");
});

it("opens source links through application navigation and other links outside the app", async () => {
  const requests: SourceNavigationRequest[] = [], clicks: boolean[] = [];
  const listener = (event: Event) => { requests.push((event as CustomEvent<SourceNavigationRequest>).detail); event.preventDefault(); };
  // Observed on window, after the application's own click handling.
  const clickListener = (event: Event) => clicks.push(event.defaultPrevented);
  window.addEventListener(SOURCE_NAVIGATION_EVENT, listener); window.addEventListener("click", clickListener);
  try {
    await render("[来源](source://notes/report.md#line{2-1:2-5}) [外链](https://example.org/a) [坏链](javascript:alert(1))");
    const link = (text: string) => [...container.querySelectorAll<HTMLAnchorElement>("a")].find(anchor => anchor.textContent === text)!;
    // The Markdown parser percent-encodes the braces of a locator; the shared parser decodes them again.
    expect(link("来源").getAttribute("href")).toBe("source://notes/report.md#line%7B2-1:2-5%7D");
    await act(async () => link("来源").click());
    // The click itself never follows the custom scheme.
    expect(requests).toHaveLength(1); expect(clicks).toEqual([true]);
    expect(requests[0]!.link).toEqual({ path: ["notes", "report.md"], locator: { kind: "line", range: { startLine: 2, startColumn: 1, endLine: 2, endColumn: 5 } } });
    expect(link("外链").target).toBe("_blank"); expect(link("外链").rel).toBe("noreferrer");
    // A destination the shared sanitizer removed stays an inert link.
    expect(link("坏链").hasAttribute("href")).toBe(false);
  } finally { window.removeEventListener(SOURCE_NAVIGATION_EVENT, listener); window.removeEventListener("click", clickListener); }
});

it("follows later document text in the same rendered view", async () => {
  await render("# 初稿\n\n第一版");
  await act(async () => { root.render(<TextDocumentPreview value={"# 定稿\n\n第二版"} label="notes/draft.md" />); await new Promise(resolve => setTimeout(resolve, 0)); });
  expect(container.querySelectorAll(".text-document-preview")).toHaveLength(1);
  expect(preview().querySelector("h1")?.textContent).toBe("定稿");
  expect(preview().textContent).not.toContain("第一版");
});

const source = "source://writings/6f1a2c34-5b6d-4e7f-8a9b-0c1d2e3f4a5b/draft.md";
const askButton = () => document.querySelector<HTMLButtonElement>('button[aria-label="问AI"]');
/** Opens the entry point, writes a comment and adds the annotation; returns what was sent to the chat. */
async function annotate(comment: string): Promise<readonly AgentEvidenceInput[]> {
  await act(async () => askButton()!.click());
  const textarea = document.querySelector<HTMLTextAreaElement>(".annotation-comment-popover textarea");
  expect(textarea).not.toBeNull();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, comment);
    textarea!.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => { document.querySelector<HTMLButtonElement>('.annotation-comment-popover button[aria-label="添加批注"]')!.click(); });
  return sendMock.mock.calls.at(-1)![2].evidence as readonly AgentEvidenceInput[];
}
async function clearSelection(): Promise<void> {
  vi.mocked(document.getSelection!).mockReturnValue({ rangeCount: 0, getRangeAt: () => { throw new Error("unreachable"); } } as unknown as Selection);
  await act(async () => { document.dispatchEvent(new Event("selectionchange")); });
}

it("offers Ask-AI over a selection and cites the matching range of the raw text", async () => {
  sendMock.mockImplementation(validatingSend);
  await render("# 标题\n\n正文 **粗体** 尾", source);
  expect(askButton()).toBeNull();
  // From inside the first text run to the end of the bold word, as a pointer drag leaves it.
  await drag(run("正文 "), 1, run("粗体"), 2);
  expect(askButton()).not.toBeNull();
  // The citation is the Markdown the selection came from, markers included, located by its rows and columns.
  expect(await annotate("看看")).toEqual([{ type: "annotation", title: "draft.md", text: "文 **粗体", comment: "看看", source: `${source}:#line{3-2:3-7}` }]);
  expect(vi.mocked(notify.error)).not.toHaveBeenCalled();
});

it("cites a rendered formula as its own LaTeX source", async () => {
  sendMock.mockImplementation(validatingSend);
  await render("公式 \\(x^2\\) 结束", source);
  await drag(run("x"), 0, run("x"), 1);
  expect(await annotate("解释一下这个式子")).toEqual([{ type: "annotation", title: "draft.md", text: "\\(x^2\\)", comment: "解释一下这个式子", source: `${source}:#line{1-4:1-10}` }]);
});

it("cites a selection in a code block as the same characters of the code", async () => {
  sendMock.mockImplementation(validatingSend);
  await render("说明\n\n```js\nconst upsilon = 20, phi = 21;\n```\n\n尾段", source);
  const code = textContaining("upsilon");
  await drag(code, code.data.indexOf("upsilon"), code, code.data.indexOf("phi") + 3);
  // The block's room begins with its fence line; the citation is the code itself, on its own row and columns.
  expect(await annotate("这两个变量")).toEqual([{ type: "annotation", title: "draft.md", text: "upsilon = 20, phi", comment: "这两个变量", source: `${source}:#line{4-7:4-23}` }]);
});

it("quotes the selection without a link when the document has no address", async () => {
  sendMock.mockImplementation(validatingSend);
  await render("公式 \\(x^2\\) 结束");
  await drag(run("公式 "), 0, run("公式 "), 2);
  const evidence = await annotate("看看");
  expect(evidence).toEqual([{ type: "annotation", title: "draft.md", text: "公式", comment: "看看" }]);
  expect(Object.hasOwn(evidence[0]!, "source")).toBe(false);
});

it("keeps the open annotation in place when the browser's selection moves on, then returns to the document", async () => {
  sendMock.mockImplementation(validatingSend);
  await render("# 标题\n\n正文", source);
  await drag(run("正文"), 0, run("正文"), 2);
  expect(askButton()).not.toBeNull();
  await act(async () => askButton()!.click());
  expect(document.querySelector(".annotation-comment-popover textarea")).not.toBeNull();
  // Typing the comment moves the page selection into the comment field.
  await clearSelection();
  expect(document.querySelector(".annotation-comment-popover textarea")).not.toBeNull();
  await act(async () => { document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 })); });
  expect(document.querySelector(".annotation-comment-popover textarea")).toBeNull();
  expect(document.activeElement).toBe(preview());
  expect(askButton()).toBeNull();
});

it("drops a selection of text that has since been replaced", async () => {
  sendMock.mockImplementation(validatingSend);
  await render("旧文", source);
  await drag(run("旧文"), 0, run("旧文"), 2);
  expect(askButton()).not.toBeNull();
  await act(async () => { root.render(<TextDocumentPreview value={"新文"} label="notes/draft.md" documentSource={source} />); await new Promise(resolve => setTimeout(resolve, 0)); });
  expect(run("新文")).toBeDefined();
  // Offsets belong to the text they were read from, not to the one shown now.
  expect(askButton()).toBeNull();
});

it("opts all of its text into the application's selection policy", async () => {
  await render("# 标题\n\n正文 **粗体**\n\n- 一\n\n> 引用\n\n公式 \\(x\\) 尾");
  // The application cancels every selection that begins outside this list; a heading or paragraph is not in it by itself.
  expect(APP_SELECTABLE_TEXT_SELECTOR).not.toMatch(/\bh1\b|\bp\b|\bli\b|\bspan\b/);
  for (const text of ["标题", "正文 ", "粗体", "一", "引用", "x", " 尾"]) expect(allowsAppTextSelection(run(text))).toBe(true);
  // A rendered formula is generated content, yet its text is the reader's to select too.
  const glyph = (() => {
    const walker = document.createTreeWalker(preview().querySelector(".katex-html")!, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) if ((node as Text).data === "x") return node as Text;
    throw new Error("no formula glyph");
  })();
  expect(allowsAppTextSelection(glyph)).toBe(true);
});

it("shows a cited range where the document is, in the rendered text, and keeps the view", async () => {
  const raw = "# 标题\n\n正文 **粗体** 尾";
  // Rows 3, columns 2 to 7 of the raw text are "文 **粗体".
  const focus = { token: {}, range: { startLine: 3, startColumn: 2, endLine: 3, endColumn: 7 }, onLocated: vi.fn(), onError: vi.fn() };
  const page = pageSelection();
  await render(raw, source, focus);
  expect(focus.onError).not.toHaveBeenCalled();
  expect(focus.onLocated).toHaveBeenCalledTimes(1);
  // The rendered text that stands for them is selected.
  expect(page.rangeCount).toBe(1); expect(page.getRangeAt(0).toString()).toBe("文 粗体");
  // What follows, such as an annotation popover, is told where that text is.
  const located = focus.onLocated.mock.calls[0]![0];
  const anchor = located.getAnchorRect();
  expect([anchor.left, anchor.top, anchor.width, anchor.height]).toEqual([40, 120, 60, 20]);
  // The same request is not answered twice.
  await render(raw, source, focus);
  expect(focus.onLocated).toHaveBeenCalledTimes(1);
  // Being selected by the page, it is what Ask-AI cites too.
  await act(async () => { document.dispatchEvent(new Event("selectionchange")); });
  expect(askButton()).not.toBeNull();
  expect(await annotate("看看")).toEqual([{ type: "annotation", title: "draft.md", text: "文 **粗体", comment: "看看", source: `${source}:#line{3-2:3-7}` }]);
});

it("waits with a cited range until the text is rendered and the document is active", async () => {
  // Columns 3 to 4 of the first row are "标题".
  const focus = { token: {}, range: { startLine: 1, startColumn: 3, endLine: 1, endColumn: 4 }, onLocated: vi.fn(), onError: vi.fn() };
  const page = pageSelection();
  await act(async () => { root.render(<TextDocumentPreview value={"# 标题"} label="notes/draft.md" active={false} focusRequest={focus} />); await new Promise(resolve => setTimeout(resolve, 0)); });
  expect(focus.onLocated).not.toHaveBeenCalled();
  await act(async () => { root.render(<TextDocumentPreview value={"# 标题"} label="notes/draft.md" active focusRequest={focus} />); });
  expect(focus.onLocated).toHaveBeenCalledTimes(1);
  expect(page.getRangeAt(0).toString()).toBe("标题");
  expect(focus.onError).not.toHaveBeenCalled();
});

it("leaves a request that another view already answered, and reports the ones it takes", async () => {
  const page = pageSelection();
  const answeredBefore = { token: {}, range: { startLine: 3, startColumn: 1, endLine: 3, endColumn: 2 }, onLocated: vi.fn(), onError: vi.fn(), isAnswered: () => true, onAnswered: vi.fn() };
  // The source view answered it before; showing the text again is not a new request.
  await render("# 标题\n\n正文", source, answeredBefore);
  expect(answeredBefore.onLocated).not.toHaveBeenCalled(); expect(answeredBefore.onAnswered).not.toHaveBeenCalled();
  expect(page.rangeCount).toBe(0);
  // A new request is this view's to answer, once.
  const taken = vi.fn();
  const focus = { token: {}, range: { startLine: 3, startColumn: 1, endLine: 3, endColumn: 2 }, onLocated: vi.fn(), onError: vi.fn(), isAnswered: () => false, onAnswered: taken };
  await render("# 标题\n\n正文", source, focus);
  expect(taken).toHaveBeenCalledTimes(1);
  expect(focus.onLocated).toHaveBeenCalledTimes(1);
  expect(page.getRangeAt(0).toString()).toBe("正文");
  await render("# 标题\n\n正文", source, focus);
  expect(taken).toHaveBeenCalledTimes(1); expect(focus.onLocated).toHaveBeenCalledTimes(1);
});

it("scrolls to the cited text only as far as brings it into view", async () => {
  const raw = "# 标题\n\n正文\n\n| a | b |\n| - | - |\n| 1 | 2 |";
  const page = pageSelection();
  // A laid-out selection has a rectangle; the test DOM has no layout.
  const rects = vi.spyOn(Range.prototype, "getClientRects").mockReturnValue([new DOMRect(40, 300, 60, 20)] as unknown as DOMRectList);
  await render(raw);
  // The document fills a viewport 600px high that begins 100px down the page and is scrolled 300px.
  const root = preview();
  vi.spyOn(root, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 100, 800, 600));
  Object.defineProperty(root, "clientHeight", { configurable: true, value: 600 });
  root.scrollTop = 300;
  const cited = (startLine: number, startColumn: number, endColumn: number) => ({ token: {}, range: { startLine, startColumn, endLine: startLine, endColumn }, onLocated: vi.fn(), onError: vi.fn() });
  // "正文" is the third row, columns 1 and 2.
  await render(raw, source, cited(3, 1, 2));
  expect(page.getRangeAt(0).toString()).toBe("正文");
  // Already in view: nothing moves.
  expect(root.scrollTop).toBe(300);
  // Below the viewport, its lower edge 224px beyond: exactly that far is scrolled.
  rects.mockReturnValue([new DOMRect(40, 880, 60, 20)] as unknown as DOMRectList);
  await render(raw, source, cited(3, 1, 2));
  expect(root.scrollTop).toBe(524);
  // Above the margin at the top.
  rects.mockReturnValue([new DOMRect(40, 60, 60, 20)] as unknown as DOMRectList);
  await render(raw, source, cited(3, 1, 2));
  expect(root.scrollTop).toBe(460);
  // A table 800px wide in a frame 400px wide scrolls sideways to its cell; the "1" is the seventh row, third column.
  const table = root.querySelector("table")!;
  Object.defineProperty(table, "scrollWidth", { configurable: true, value: 800 });
  Object.defineProperty(table, "clientWidth", { configurable: true, value: 400 });
  vi.spyOn(table, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 400, 100));
  rects.mockReturnValue([new DOMRect(500, 560, 60, 20)] as unknown as DOMRectList);
  await render(raw, source, cited(7, 3, 3));
  expect(page.getRangeAt(0).toString()).toBe("1");
  expect(table.scrollLeft).toBe(168);
  expect(root.scrollTop).toBe(460);
});

it("reaches sideways, inside a wide displayed formula, the part that the cited text lies in", async () => {
  // A displayed formula is selected as a whole. The cited text is its last term.
  const latex = "\\[" + Array.from({ length: 20 }, (_, index) => `a_{${index}}`).join(" + ") + "\\]";
  const raw = `公式\n\n${latex}\n`;
  const term = "a_{19}", line = raw.split("\n")[2]!, startColumn = Array.from(line.slice(0, line.indexOf(term))).length + 1;
  pageSelection();
  // Ten pieces of the rendered formula lie side by side; the box that scrolls them is 400px wide.
  const pieces = Array.from({ length: 10 }, (_, index) => new DOMRect(41 + index * 60, 300, 50, 20));
  vi.spyOn(Range.prototype, "getClientRects").mockReturnValue(pieces as unknown as DOMRectList);
  await render(raw, source);
  const root = preview();
  vi.spyOn(root, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 100, 800, 600));
  Object.defineProperty(root, "clientHeight", { configurable: true, value: 600 });
  const box = root.querySelector<HTMLElement>(".text-document-preview-math")!;
  Object.defineProperty(box, "scrollWidth", { configurable: true, value: 650 });
  Object.defineProperty(box, "clientWidth", { configurable: true, value: 400 });
  vi.spyOn(box, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 400, 100));
  await render(raw, source, { token: {}, range: { startLine: 3, startColumn, endLine: 3, endColumn: startColumn + term.length - 1 }, onLocated: vi.fn(), onError: vi.fn() });
  // The last piece is reached: its right edge, and the 8px of air the view keeps, is what the box scrolls.
  expect(box.scrollLeft).toBe(239);
  // A text that names its own characters is shown from its start instead.
  vi.mocked(Range.prototype.getClientRects).mockReturnValue(pieces.slice(0, 1) as unknown as DOMRectList);
  box.scrollLeft = 0;
  await render(raw, source, { token: {}, range: { startLine: 1, startColumn: 1, endLine: 1, endColumn: 2 }, onLocated: vi.fn(), onError: vi.fn() });
  expect(box.scrollLeft).toBe(0);
});

it("anchors what follows to the first part of the selected text that the document shows", async () => {
  pageSelection();
  // The selection begins left of the document, as a wide formula does once its cited part has been reached.
  vi.spyOn(Range.prototype, "getClientRects").mockReturnValue([new DOMRect(-2000, 120, 7, 27), new DOMRect(300, 120, 20, 27)] as unknown as DOMRectList);
  const focus = { token: {}, range: { startLine: 3, startColumn: 1, endLine: 3, endColumn: 2 }, onLocated: vi.fn(), onError: vi.fn() };
  await render("# 标题\n\n正文", source, focus);
  const root = preview();
  vi.spyOn(root, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 1024, 768));
  const anchor = focus.onLocated.mock.calls[0]![0].getAnchorRect();
  expect([anchor.left, anchor.top, anchor.width, anchor.height]).toEqual([300, 120, 20, 27]);
  // A part that only reaches into the document comes next; one entirely outside it is not offered.
  vi.mocked(Range.prototype.getClientRects).mockReturnValue([new DOMRect(-2000, 120, 7, 27), new DOMRect(-40, 120, 60, 27)] as unknown as DOMRectList);
  const partly = focus.onLocated.mock.calls[0]![0].getAnchorRect();
  expect([partly.left, partly.width]).toEqual([-40, 60]);
});

it("reports a cited position the text no longer has", async () => {
  const focus = { token: {}, range: { startLine: 9, startColumn: 1, endLine: 9, endColumn: 2 }, onLocated: vi.fn(), onError: vi.fn() };
  pageSelection();
  await render("# 标题", undefined, focus);
  expect(focus.onError).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: "来源行号超出当前文件，文件可能已变化" }));
  expect(focus.onLocated).not.toHaveBeenCalled();
});

