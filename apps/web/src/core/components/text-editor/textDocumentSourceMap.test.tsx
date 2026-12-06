// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { jsx, jsxs, Fragment } from "react/jsx-runtime";
import { toJsxRuntime } from "hast-util-to-jsx-runtime";
import type { ElementContent } from "hast";
import { Text as DocumentLines } from "@codemirror/state";
import { afterEach, expect, it } from "vitest";
import { MarkdownCompiler } from "../../features/agent/markdown/compileMarkdown";
import { blockSourceBounds, lineRangeOffsets, rawLineRange, rawSelection, renderedRange, withSourcePositions } from "./textDocumentSourceMap";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.replaceChildren(); });

/** The blocks the preview receives from the production compiler, prepared the same way. */
function prepared(raw: string) {
  const trees = new MarkdownCompiler().render({ value: raw, reveal: false, streaming: false }).flatMap(patch => patch.tree ? [patch.tree] : []);
  const rooms = blockSourceBounds(trees, raw);
  return trees.map((tree, index) => tree.type === "text" && tree.value.trim() === "" ? tree : withSourcePositions(tree, rooms[index], raw));
}
async function render(raw: string): Promise<HTMLElement> {
  const container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  await act(async () => { root!.render(toJsxRuntime({ type: "root", children: prepared(raw) }, { Fragment, jsx, jsxs, passKeys: true, passNode: true })); });
  return container;
}
function textNodes(within: Node): Text[] {
  const walker = document.createTreeWalker(within, NodeFilter.SHOW_TEXT), found: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) found.push(node as Text);
  return found;
}
const run = (within: Node, value: string) => textNodes(within).find(node => node.data === value)!;
/** A page selection from one DOM position to another, as a pointer drag leaves it. */
function selectionBetween(start: Node, startOffset: number, end: Node, endOffset: number): Selection {
  const range = document.createRange(); range.setStart(start, startOffset); range.setEnd(end, endOffset);
  return { rangeCount: 1, getRangeAt: () => range } as unknown as Selection;
}

it("names the raw offsets of each text run, and leaves the cached blocks untouched", async () => {
  const raw = "# 标题\n\n正文 **粗体** 尾\n\n| a | b |\n| - | - |\n| 1 | 2 |";
  const blocks = new MarkdownCompiler().render({ value: raw, reveal: false, streaming: false }).flatMap(patch => patch.tree ? [patch.tree] : []);
  const before = JSON.stringify(blocks);
  withSourcePositions(blocks[1]!, blockSourceBounds(blocks, raw)[1], raw);
  expect(JSON.stringify(blocks)).toBe(before);

  const container = await render(raw);
  const bold = run(container, "粗体")!;
  expect(bold.parentElement!.getAttribute("data-text-from")).toBe(String(raw.indexOf("粗体")));
  expect(bold.parentElement!.getAttribute("data-text-to")).toBe(String(raw.indexOf("粗体") + 2));
  // Browsers foster-parent elements out of tables, so the breaks between rows stay bare.
  expect(container.querySelectorAll("table > span, thead > span, tbody > span, tr > span")).toHaveLength(0);
});

it("maps a selection back to the same characters of the raw Markdown", async () => {
  const raw = "# 标题\n\n正文 **粗体** 尾\n\n| a | b |\n| - | - |\n| 1 | 2 |";
  const container = await render(raw);
  const bold = run(container, "粗体")!, lead = run(container, "正文 ")!;
  const slice = (selection: Selection) => { const range = rawSelection(container, selection, raw)!; return raw.slice(range.from, range.to); };
  // Inside one text run.
  expect(slice(selectionBetween(bold, 0, bold, 2))).toBe("粗体");
  // Across inline markup: the citation keeps the source, markers included.
  expect(slice(selectionBetween(lead, 1, bold, 2))).toBe("文 **粗体");
  // From a cell to the end of the table.
  expect(slice(selectionBetween(run(container, "a")!, 0, run(container, "2")!, 1))).toBe("a | b |\n| - | - |\n| 1 | 2");
  // An element boundary stands for the first and the last character it contains.
  const paragraph = bold.parentElement!.closest("p")!;
  const whole = document.createRange(); whole.setStart(paragraph, 0); whole.setEnd(paragraph, paragraph.childNodes.length);
  expect(slice({ rangeCount: 1, getRangeAt: () => whole } as unknown as Selection)).toBe("正文 **粗体** 尾");
});

it("maps a rendered formula to its own LaTeX source", async () => {
  const raw = "公式 \\(x^2\\) 结束";
  const container = await render(raw);
  const glyph = textNodes(container.querySelector(".katex-html")!).find(node => node.data === "x")!;
  expect(rawSelection(container, selectionBetween(glyph, 0, glyph, 1), raw)).toEqual({ from: raw.indexOf("\\("), to: raw.indexOf(")") + 1 });
});

it("maps a displayed formula, a block without a position, to its own LaTeX block", async () => {
  const raw = "前一段\n\n\\[\nE = mc^2\n\\]\n\n后一段";
  const trees = new MarkdownCompiler().render({ value: raw, reveal: false, streaming: false }).flatMap(patch => patch.tree ? [patch.tree] : []);
  // Only the two paragraphs carry a position; the formula block and the breaks around it do not.
  expect(trees.map(tree => tree.position?.start.offset)).toEqual([0, undefined, undefined, undefined, 21]);
  expect(blockSourceBounds(trees, raw)[2]).toEqual({ start: 3, end: 21 });
  const container = await render(raw);
  const glyph = textNodes(container.querySelector(".katex-html")!).find(node => node.data === "E")!;
  const cited = rawSelection(container, selectionBetween(glyph, 0, glyph, 1), raw)!;
  // The blank lines that separate the block from its neighbours are not part of the formula.
  expect(raw.slice(cited.from, cited.to)).toBe("\\[\nE = mc^2\n\\]");
});

it("rooms a displayed formula that is followed by literal HTML, or that ends the text", async () => {
  const blocks = (value: string) => new MarkdownCompiler().render({ value, reveal: false, streaming: false }).flatMap(patch => patch.tree ? [patch.tree] : []);
  const isFormula = (tree: { type: string; tagName?: string }) => tree.tagName === "agent-math";
  const head = "说明\n\n\\[\nx^2\n\\]\n\n", literal = "<div>原始</div>", tail = "\n\n尾段";
  const raw = head + literal + tail;
  const trees = blocks(raw), rooms = blockSourceBounds(trees, raw);
  // Literal HTML lost its position when it became plain text; as its own source it is located, and anchors the formula.
  const htmlIndex = trees.findIndex(tree => tree.type === "text" && tree.value === literal);
  expect(rooms[htmlIndex]).toEqual({ start: head.length, end: head.length + literal.length });
  expect(rooms[trees.findIndex(isFormula)]).toEqual({ start: 2, end: head.length });
  // With nothing behind it, the block runs to the end of the text.
  const ending = head.trimEnd();
  expect(blockSourceBounds(blocks(ending), ending)[blocks(ending).findIndex(isFormula)]).toEqual({ start: 2, end: ending.length });
  // A glyph selected in the displayed formula cites the LaTeX block alone.
  const container = await render(raw);
  const glyph = textNodes(container.querySelector(".katex-html")!).find(node => node.data === "x")!;
  const cited = rawSelection(container, selectionBetween(glyph, 0, glyph, 1), raw)!;
  expect(raw.slice(cited.from, cited.to)).toBe("\\[\nx^2\n\\]");
});

it("keeps literal HTML addressable as its own source", async () => {
  const raw = "前 <b>粗</b> 后";
  const container = await render(raw);
  const slice = (start: Text, from: number, end: Text, to: number) => { const range = rawSelection(container, selectionBetween(start, from, end, to), raw)!; return raw.slice(range.from, range.to); };
  const open = run(container, "<b>")!, body = run(container, "粗")!;
  expect(slice(open, 0, open, 3)).toBe("<b>");
  expect(slice(body, 0, body, 1)).toBe("粗");
});

it("places the content of a code block after its fence, where its own characters are", async () => {
  const raw = "说明\n\n```js\nconst upsilon = 20, phi = 21;\n```\n\n尾段";
  const container = await render(raw);
  const text = textNodes(container.querySelector("pre")!).find(node => node.data.includes("upsilon"))!;
  // The block's room begins with its fence; a selection in the code cites the same characters of the file, not a fence line earlier.
  const from = text.data.indexOf("upsilon"), to = text.data.indexOf("phi") + 3;
  expect(rawSelection(container, selectionBetween(text, from, text, to), raw)).toEqual({ from: raw.indexOf("upsilon"), to: raw.indexOf("phi") + 3 });
  expect(raw.slice(raw.indexOf("upsilon"), raw.indexOf("phi") + 3)).toBe("upsilon = 20, phi");
  // A cited range inside the code selects that text and no other.
  expect(renderedRange(container, raw.indexOf("phi"), raw.indexOf("phi") + 3)!.toString()).toBe("phi");
});

it("places the content of a code block the file leaves unclosed", async () => {
  const raw = "说明\n\n```js\nconst end = 1";
  const container = await render(raw);
  const text = textNodes(container.querySelector("pre")!).find(node => node.data.includes("end"))!;
  const cited = rawSelection(container, selectionBetween(text, text.data.indexOf("end"), text, text.data.indexOf("end") + 3), raw)!;
  expect(raw.slice(cited.from, cited.to)).toBe("end");
});

it("keeps apart consecutive text that lost its position", async () => {
  const raw = "前 <b></b> 后";
  const container = await render(raw);
  const slice = (start: Text, from: number, end: Text, to: number) => { const range = rawSelection(container, selectionBetween(start, from, end, to), raw)!; return raw.slice(range.from, range.to); };
  // Both tags lie in the same room; each stands for its own characters, the second after the first.
  expect(slice(run(container, "<b>")!, 0, run(container, "<b>")!, 3)).toBe("<b>");
  expect(slice(run(container, "</b>")!, 0, run(container, "</b>")!, 4)).toBe("</b>");
});

it("lets text that is no longer its own source stand for its room as a whole", async () => {
  const raw = "甲 乙 丙";
  // A made-up tree: a paragraph whose text the pipeline rewrote, so that the file no longer reads like it.
  const paragraph: ElementContent = { type: "element", tagName: "p", properties: {}, position: { start: { line: 1, column: 1, offset: 0 }, end: { line: 1, column: 6, offset: 5 } }, children: [{ type: "text", value: "改写后的文字" }] };
  const container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  await act(async () => { root!.render(toJsxRuntime({ type: "root", children: [withSourcePositions(paragraph, { start: 0, end: 5 }, raw)] }, { Fragment, jsx, jsxs, passKeys: true, passNode: true })); });
  const text = run(container, "改写后的文字")!;
  // One character of it cites the whole paragraph rather than a character of the file that it does not match.
  expect(rawSelection(container, selectionBetween(text, 1, text, 2), raw)).toEqual({ from: 0, to: 5 });
  expect(renderedRange(container, 1, 2)!.toString()).toBe("改写后的文字");
});

it("counts a surrogate pair as one character and never splits it", async () => {
  const raw = "😀 前 **后**";
  const container = await render(raw);
  const lead = run(container, "😀 前 ")!;
  const within = (from: number, to: number) => { const range = rawSelection(container, selectionBetween(lead, from, lead, to), raw)!; return raw.slice(range.from, range.to); };
  // A start between the emoji's two units moves past the whole character.
  expect(within(1, 5)).toBe(" 前 ");
  // An end between them would select nothing.
  expect(rawSelection(container, selectionBetween(lead, 0, lead, 1), raw)).toBeNull();
  const after = raw.indexOf("后");
  // One-based rows, code-point columns, the last character included.
  expect(rawLineRange(DocumentLines.of(raw.split("\n")), after, after + 1)).toEqual({ startLine: 1, startColumn: 7, endLine: 1, endColumn: 7 });
});

it("counts a selection that begins outside the document from the document's edge", async () => {
  const raw = "# 标题\n\n正文 **粗体** 尾";
  const container = await render(raw);
  const outside = document.createElement("p"); outside.textContent = "elsewhere"; document.body.append(outside);
  /** The test DOM rewrites a start that lies in another tree, so this range states it directly. */
  const fromOutside = (offset: number) => {
    const range = document.createRange(); range.setEnd(run(container, "粗体")!, 2);
    for (const [name, value] of [["startContainer", outside.firstChild], ["startOffset", offset], ["collapsed", false]] as const) {
      Object.defineProperty(range, name, { value, configurable: true });
    }
    return { rangeCount: 1, getRangeAt: () => range } as unknown as Selection;
  };
  const range = rawSelection(container, fromOutside(2), raw)!;
  expect(raw.slice(range.from, range.to)).toBe("标题\n\n正文 **粗体");
  // A selection with no end inside the document is not a selection of it, whichever else it spans.
  expect(rawSelection(container, selectionBetween(outside.firstChild!, 1, outside.firstChild!, 4), raw)).toBeNull();
});

it("ignores an absent, collapsed or blank selection", async () => {
  const raw = "- 一\n- 二";
  const container = await render(raw);
  expect(rawSelection(container, null, raw)).toBeNull();
  expect(rawSelection(container, { rangeCount: 0, getRangeAt: () => { throw new Error("unreachable"); } } as unknown as Selection, raw)).toBeNull();
  const item = run(container, "一")!;
  expect(rawSelection(container, selectionBetween(item, 0, item, 0), raw)).toBeNull();
  // The break the pipeline puts between two list items is not a character of the file.
  const breakNode = textNodes(container).find(node => node.data === "\n")!;
  expect(breakNode.parentElement!.hasAttribute("data-text-from")).toBe(false);
  expect(rawSelection(container, selectionBetween(breakNode, 0, breakNode, 1), raw)).toBeNull();
  // A selection that ends on the break after an item does not widen to the next item's marker.
  const afterItem = item.parentElement!.closest("li")!.nextSibling as Text;
  expect(afterItem.data).toBe("\n");
  const endingOnBreak = rawSelection(container, selectionBetween(item, 0, afterItem, 1), raw)!;
  expect(raw.slice(endingOnBreak.from, endingOnBreak.to)).toBe("一");
});

it("converts cited rows and columns to raw offsets by the rule of rawLineRange", () => {
  const raw = "😀首行\n第二行\n\n末行";
  const doc = DocumentLines.of(raw.split("\n"));
  expect(lineRangeOffsets(doc, { startLine: 2, startColumn: 1, endLine: 2, endColumn: 3 })).toEqual({ from: raw.indexOf("第二行"), to: raw.indexOf("第二行") + 3 });
  // The emoji is one column and two units: the second and third columns are the two characters after it.
  expect(lineRangeOffsets(doc, { startLine: 1, startColumn: 2, endLine: 1, endColumn: 3 })).toEqual({ from: 2, to: 4 });
  expect(raw.slice(2, 4)).toBe("首行");
  expect(rawLineRange(doc, 2, 4)).toEqual({ startLine: 1, startColumn: 2, endLine: 1, endColumn: 3 });
  // Columns count characters, not units: the line has four units and three columns.
  expect(() => lineRangeOffsets(doc, { startLine: 1, startColumn: 1, endLine: 1, endColumn: 4 })).toThrow("来源列号超出当前文件，文件可能已变化");
  expect(() => lineRangeOffsets(doc, { startLine: 9, startColumn: 1, endLine: 9, endColumn: 2 })).toThrow("来源行号超出当前文件，文件可能已变化");
  expect(() => lineRangeOffsets(doc, { startLine: 2, startColumn: 1, endLine: 2, endColumn: 8 })).toThrow("来源列号超出当前文件，文件可能已变化");
});

it("finds the rendered range that stands for a cited raw range", async () => {
  const raw = "# 标题\n\n正文 **粗体** 尾\n\n公式 \\(x^2\\) 完";
  const container = await render(raw);
  const range = (from: number, to: number) => renderedRange(container, from, to)!;
  const selected = (from: number, to: number) => range(from, to).toString();
  const at = (value: string) => raw.indexOf(value);
  // Inside one text run, and across inline markup.
  expect(selected(at("正文"), at("正文") + 2)).toBe("正文");
  expect(selected(at("文"), at("体") + 1)).toBe("文 粗体");
  // A raw end that lies inside the markup counts up to the last character before it.
  expect(selected(at("正文"), at("**粗体"))).toBe("正文 ");
  expect(selected(at("**粗体"), at("粗体") + 2)).toBe("粗体");
  // A rendered formula counts as a whole, from its first glyph to its last.
  const formula = at("\\("), end = raw.indexOf(")") + 1;
  const whole = range(formula, end);
  expect([whole.startContainer.textContent, whole.startOffset, whole.endContainer.textContent, whole.endOffset]).toEqual(["x", 0, "2", 1]);
  const into = range(at("公式"), end - 1);
  expect([into.startContainer.textContent, into.startOffset, into.endContainer.textContent, into.endOffset]).toEqual(["公式 ", 0, "2", 1]);
  // A cited range that covers no character of its own selects nothing, at the first character that follows.
  const markup = range(at("**"), at("**") + 2);
  expect(markup.collapsed).toBe(true); expect([markup.startContainer.textContent, markup.startOffset]).toEqual(["粗体", 0]);
  expect(range(at("文"), at("文")).collapsed).toBe(true);
  // Nothing lies beyond the end of the text.
  expect(renderedRange(container, raw.length + 5, raw.length + 9)).toBeNull();
});

