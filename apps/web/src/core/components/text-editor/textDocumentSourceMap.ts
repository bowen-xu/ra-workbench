import type { Element as HastElement, ElementContent, RootContent } from "hast";
import { Text as DocumentLines } from "@codemirror/state";
import type { SourceLineRange } from "@research-assistant/core/source";

/** Offsets in a document's raw text: the Markdown itself, before any rendering. */
export interface RawTextRange { readonly from: number; readonly to: number }

/** Marks a text run with the raw offsets of exactly its own characters. */
const TEXT_FROM = "data-text-from", TEXT_TO = "data-text-to";
/** Marks an element with the raw range that a selection inside it stands for. */
const SOURCE_FROM = "data-source-from", SOURCE_TO = "data-source-to";

/** Browsers move elements out of these, so the line breaks between their rows stay bare. */
const LOOSE_TEXT_PARENTS: ReadonlySet<string> = new Set(["table", "tbody", "thead", "tfoot", "tr"]);

/** A source room whose ends are unknown stays open on that side. */
export interface SourceRoom { readonly start: number | undefined; readonly end: number | undefined }

/** Source room of each top-level block. A block the pipeline generated without a position, such as
 * displayed mathematics, takes the span between its positioned neighbours, up to either end of the text.
 * Literal HTML loses its position when it is made plain text, yet still equals its own source, so it is located. */
export function blockSourceBounds(blocks: readonly RootContent[], raw: string): SourceRoom[] {
  // Known rooms: a position of its own, or text that is its own source and therefore can be found.
  const anchors: SourceRoom[] = blocks.map(block => ({ start: block.position?.start.offset, end: block.position?.end.offset }));
  let located = 0;
  for (let index = 0; index < blocks.length; index++) {
    const block = blocks[index]!, position = block.position;
    if (position?.end.offset !== undefined) { located = position.end.offset; continue; }
    if (block.type !== "text" || block.value.trim() === "") continue;
    let limit = raw.length;
    for (let after = index + 1; after < blocks.length; after++) {
      const at = blocks[after]!.position?.start.offset;
      if (at !== undefined) { limit = at; break; }
    }
    const found = raw.indexOf(block.value, located);
    if (found !== -1 && found + block.value.length <= limit) {
      anchors[index] = { start: found, end: found + block.value.length };
      located = found + block.value.length;
    }
  }
  // A block without a room of its own begins where the previous anchored one ended...
  const rooms: SourceRoom[] = [];
  let before: number | undefined = 0;
  for (const anchor of anchors) {
    rooms.push({ start: anchor.start ?? before, end: anchor.end });
    if (anchor.end !== undefined) before = anchor.end;
  }
  // ...and ends where the next anchored one begins.
  let after: number | undefined = raw.length;
  for (let index = rooms.length - 1; index >= 0; index--) {
    if (rooms[index]!.end === undefined) rooms[index] = { start: rooms[index]!.start, end: after };
    if (anchors[index]!.start !== undefined) after = anchors[index]!.start;
  }
  return rooms;
}

/** Source room a node without a position may occupy: between its positioned neighbours. */
function betweenNeighbours(node: HastElement, index: number): SourceRoom {
  let start: number | undefined, end: number | undefined;
  for (let before = index - 1; before >= 0; before--) {
    const at = node.children[before]!.position?.end.offset;
    if (at !== undefined) { start = at; break; }
  }
  for (let after = index + 1; after < node.children.length; after++) {
    const at = node.children[after]!.position?.start.offset;
    if (at !== undefined) { end = at; break; }
  }
  return { start, end };
}

/** Where a text the pipeline left without a position has its own characters in the raw text: the first
 * place at or after `after`, inside its room, that reads exactly like it. Null when nothing there does,
 * because the text no longer is its own source. */
function place(value: string, room: SourceRoom, raw: string, after: number | undefined): RawTextRange | null {
  // A code block ends with a line break that the raw text need not have.
  const line = value.endsWith("\n") ? value.slice(0, -1) : value;
  const limit = room.end ?? raw.length;
  const found = line === "" ? -1 : raw.indexOf(line, Math.max(room.start ?? 0, after ?? 0));
  if (found === -1) return null;
  const to = raw.startsWith(value, found) ? found + value.length : found + line.length;
  return to <= limit ? { from: found, to } : null;
}

function positioned(node: ElementContent, bounds: SourceRoom, raw: string, after: number | undefined): ElementContent {
  const start = node.position?.start.offset, end = node.position?.end.offset;
  const own = start !== undefined && end !== undefined;
  const span: SourceRoom = own ? { start, end } : bounds;
  const known = span.start !== undefined && span.end !== undefined;
  const marked = known ? { [SOURCE_FROM]: String(span.start), [SOURCE_TO]: String(span.end) } : {};
  if (node.type === "text") {
    // Whitespace the pipeline generated, such as the breaks between list items, is not source of its own.
    if (!known || (!own && node.value.trim() === "")) return node;
    // Text without a position, such as the content of a code block or literal HTML, still is its own source.
    // Its room does not begin with it: the room of a code block begins with its fence. Its characters are
    // looked for after what came before it. Text the raw no longer reads like stands for its room as a whole.
    const exact: RawTextRange | null = own && start !== undefined && end !== undefined ? { from: start, to: end } : place(node.value, span, raw, after);
    return { type: "element", tagName: "span", properties: exact ? { [TEXT_FROM]: String(exact.from), [TEXT_TO]: String(exact.to) } : marked, children: [node] };
  }
  if (node.type !== "element") return node;
  const properties = { ...node.properties, ...marked };
  // A generated subtree is not descended into: nothing inside it has a source of its own.
  if (!own) return known ? { ...node, properties } : node;
  const outer: SourceRoom = { start, end };
  const loose = LOOSE_TEXT_PARENTS.has(node.tagName);
  // Text without positions that follows other such text is looked for after the one before it.
  let reached = outer.start;
  const children = node.children.map((child, index) => {
    if (loose && child.type === "text") return child;
    // Without a positioned neighbour the room extends to this element's own edge.
    const room = betweenNeighbours(node, index);
    const placed = positioned(child, { start: room.start ?? outer.start, end: room.end ?? outer.end }, raw, reached);
    const until = child.type === "text" ? placed.type === "element" ? placed.properties[TEXT_TO] : undefined : child.position?.end.offset;
    if (until !== undefined && until !== null) reached = Math.max(reached ?? 0, Number(until));
    return placed;
  });
  return { ...node, properties, children };
}

/** Copies a rendered block so that every text run names the raw offsets it came from.
 * Text the pipeline left without a position, such as the content of a code block or literal HTML, is placed
 * where the raw text reads like it. A generated subtree (a rendered formula) gets `room`, the raw span between
 * its positioned neighbours, and a selection inside it, as inside text the raw no longer reads like, stands
 * for that whole span. The cached trees themselves are never changed. */
export function withSourcePositions(node: RootContent, room: SourceRoom | undefined, raw: string): RootContent {
  return node.type === "doctype" ? node : positioned(node, room ?? { start: undefined, end: undefined }, raw, undefined);
}

/** Text a reader can cite: a source run, or generated text that says something. */
function isContent(text: Text): boolean {
  return text.parentElement?.hasAttribute(TEXT_FROM) === true || text.data.trim() !== "";
}

function firstText(node: Node, forward: boolean): Text | null {
  if (node.nodeType === 3) return isContent(node as Text) ? node as Text : null;
  const children = node.childNodes;
  for (let index = forward ? 0 : children.length - 1; index >= 0 && index < children.length; index += forward ? 1 : -1) {
    const found = firstText(children[index]!, forward);
    if (found) return found;
  }
  return null;
}

/** One end of a selection as a raw offset. A coarse end stands for a whole generated range,
 * such as a formula, instead of for one character of the file. */
interface RawPoint { readonly at: number; readonly coarse: boolean }

/** Raw offset that one end of a position inside the rendered text stands for. */
function textOffset(text: Text, offset: number, edge: "start" | "end"): RawPoint | null {
  const owner = text.parentElement;
  const own = owner?.getAttribute(TEXT_FROM);
  if (own !== null && own !== undefined) {
    const units = text.data;
    let at = offset;
    // A surrogate pair is one character: an end never splits it.
    if (at > 0 && at < units.length && isLowSurrogate(units.charCodeAt(at))) at += edge === "start" ? 1 : -1;
    return { at: Number(own) + at, coarse: false };
  }
  // Generated content, such as a rendered formula, stands for its nearest source-backed element as a whole.
  const scoped = owner?.closest(`[${SOURCE_FROM}]`);
  const attribute = scoped?.getAttribute(edge === "start" ? SOURCE_FROM : SOURCE_TO);
  return attribute === null || attribute === undefined ? null : { at: Number(attribute), coarse: true };
}

function boundary(container: Node, offset: number, edge: "start" | "end"): RawPoint | null {
  if (container.nodeType === 3) {
    const text = container as Text;
    // A bare break between two elements counts as the boundary between them.
    if (isContent(text) || !text.parentElement) return textOffset(text, offset, edge);
    const at = Array.prototype.indexOf.call(text.parentElement.childNodes, text);
    return boundary(text.parentElement, edge === "start" ? at : at + 1, edge);
  }
  const children = container.childNodes;
  // An element boundary: the first character at or after it, or the last one before it.
  for (let index = edge === "start" ? offset : offset - 1; index >= 0 && index < children.length; index += edge === "start" ? 1 : -1) {
    const text = firstText(children[index]!, edge === "start");
    if (text) return textOffset(text, edge === "start" ? 0 : text.data.length, edge);
  }
  return null;
}

/** The raw offsets of a page selection inside a rendered document, or null without selected text of it. */
export function rawSelection(root: HTMLElement, selection: Selection | null, raw: string): RawTextRange | null {
  if (!selection || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (range.collapsed) return null;
  const startsInside = root.contains(range.startContainer), endsInside = root.contains(range.endContainer);
  // A selection belongs to this document only when at least one of its ends is inside it;
  // one made elsewhere, or one enclosing the page, is not a citation of the whole file.
  if (!startsInside && !endsInside) return null;
  // An end outside the document counts from the document's edge.
  const from = startsInside ? boundary(range.startContainer, range.startOffset, "start") : boundary(root, 0, "start");
  const to = endsInside ? boundary(range.endContainer, range.endOffset, "end") : boundary(root, root.childNodes.length, "end");
  if (!from || !to || to.at <= from.at) return null;
  // The room of generated content includes the blank lines that separate blocks; those are not part of it.
  const start = from.at + (from.coarse ? /^(?:[ \t]*\r?\n)+/u.exec(raw.slice(from.at, to.at))?.[0].length ?? 0 : 0);
  const end = to.at - (to.coarse ? /\r?\n(?:[ \t]*\r?\n)*[ \t]*$/u.exec(raw.slice(start, to.at))?.[0].length ?? 0 : 0);
  // Line breaks and spaces alone are not something to ask about.
  return end <= start || !raw.slice(start, end).trim() ? null : { from: start, to: end };
}

/** Rows run through the file; columns count Unicode code points from 1 and the last
 * character is included. A line break at either end is not a character of a row. */
export function rawLineRange(doc: DocumentLines, from: number, to: number): SourceLineRange {
  const start = from < to && doc.sliceString(from, from + 1) === "\n" ? from + 1 : from;
  const end = to > start && doc.sliceString(to - 1, to) === "\n" ? to - 1 : to;
  const first = doc.lineAt(start), last = doc.lineAt(end);
  return { startLine: first.number, startColumn: Array.from(first.text.slice(0, start - first.from)).length + 1,
    endLine: last.number, endColumn: Array.from(last.text.slice(0, end - last.from)).length };
}

/** The offsets in the raw text of a cited range of rows and columns, by the same rule as `rawLineRange`.
 * A position the text no longer has is reported, never guessed. */
export function lineRangeOffsets(doc: DocumentLines, range: SourceLineRange): RawTextRange {
  if (range.endLine > doc.lines) throw new Error("来源行号超出当前文件，文件可能已变化");
  const start = doc.line(range.startLine), end = doc.line(range.endLine);
  const startChars = Array.from(start.text), endChars = Array.from(end.text);
  if (range.startColumn > startChars.length || range.endColumn > endChars.length) throw new Error("来源列号超出当前文件，文件可能已变化");
  return { from: start.from + startChars.slice(0, range.startColumn - 1).join("").length, to: end.from + endChars.slice(0, range.endColumn).join("").length };
}

/** One run of rendered text and the raw range it stands for. A coarse run is generated content,
 * such as a glyph of a rendered formula, and stands for its whole range. */
interface RenderedRun { readonly text: Text; readonly from: number; readonly to: number; readonly coarse: boolean }

/** Every run of citable text under an element, in reading order. */
function renderedRuns(root: HTMLElement): RenderedRun[] {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT), runs: RenderedRun[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node as Text;
    if (!isContent(text)) continue;
    const owner = text.parentElement;
    const own = owner?.getAttribute(TEXT_FROM);
    if (owner && own !== null && own !== undefined) { runs.push({ text, from: Number(own), to: Number(owner.getAttribute(TEXT_TO)), coarse: false }); continue; }
    const scoped = owner?.closest(`[${SOURCE_FROM}]`);
    const start = scoped?.getAttribute(SOURCE_FROM), end = scoped?.getAttribute(SOURCE_TO);
    if (scoped && start !== null && start !== undefined && end !== null && end !== undefined) runs.push({ text, from: Number(start), to: Number(end), coarse: true });
  }
  return runs;
}

function isLowSurrogate(code: number): boolean { return code >= 0xdc00 && code <= 0xdfff; }

/** The raw range that a piece of rendered text stands for as a whole, such as a rendered formula, or null
 * when the text is its own source and names its own characters. */
export function generatedRoom(node: Node): RawTextRange | null {
  // From the text's own element upwards; `Element` here is the document's, the markup tree's is named in full.
  for (let element = node.nodeType === Node.TEXT_NODE ? node.parentElement : node as Element; element; element = element.parentElement) {
    // A run that names its own characters comes first, before the element whose range it lies in.
    if (element.hasAttribute(TEXT_FROM)) return null;
    if (element.hasAttribute(SOURCE_FROM) && element.hasAttribute(SOURCE_TO)) return { from: Number(element.getAttribute(SOURCE_FROM)), to: Number(element.getAttribute(SOURCE_TO)) };
  }
  return null;
}

/** A raw offset placed inside one text run; a surrogate pair is never split. */
function unitAt(text: Text, offset: number, edge: "start" | "end"): number {
  const units = text.data;
  let at = Math.max(0, Math.min(offset, units.length));
  if (at > 0 && at < units.length && isLowSurrogate(units.charCodeAt(at))) at += edge === "start" ? 1 : -1;
  return at;
}

/** The rendered range that stands for a raw range: it begins at the first character at or after the raw start
 * and ends at the last one at or before the raw end. Generated content counts as a whole. A raw range that
 * covers no character of its own, such as one that lies inside markup, selects nothing. */
export function renderedRange(root: HTMLElement, from: number, to: number): Range | null {
  const runs = renderedRuns(root);
  const first = runs.findIndex(run => run.to > from);
  if (first < 0) return null;
  const head = runs[first]!;
  let last = first;
  for (let index = runs.length - 1; index > first; index--) if (runs[index]!.from < to) { last = index; break; }
  const tail = runs[last]!;
  const start = head.coarse || from < head.from ? 0 : unitAt(head.text, from - head.from, "start");
  const end = tail.coarse || to > tail.to ? tail.text.data.length : unitAt(tail.text, to - tail.from, "end");
  const range = document.createRange();
  range.setStart(head.text, start);
  range.setEnd(tail.text, last === first && end < start ? start : end);
  return range;
}
