// @vitest-environment happy-dom
import {act} from "react";
import {createRoot, type Root} from "react-dom/client";
import {BlockNoteEditor} from "@blocknote/core";
import {afterEach, beforeEach, expect, it, vi} from "vitest";
import {baseBlockEditorSchema} from "./baseSchema";
import {NoteEditorSurface} from "./NoteEditorSurface";
import {blockNoteToNoteDocument, noteDocumentToBlockNote} from "../../features/notes/editor/blockNoteAdapter";
import {notePageId} from "@research-assistant/core/notes";

let host: HTMLDivElement, root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => {await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals();});

function createEditor() {
  return BlockNoteEditor.create({schema: baseBlockEditorSchema, initialContent: [{
    id: "table", type: "table", props: {caption: ""},
    content: {type: "tableContent", rows: [{cells: ["first", "second"]}]},
  }]}) as unknown as typeof baseBlockEditorSchema.BlockNoteEditor;
}
function button(label: string, container: ParentNode = host): HTMLButtonElement {
  const found = container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  if (!found) throw new Error(`Missing ${label}`);
  return found;
}
function alignment(editor: ReturnType<typeof createEditor>): unknown {
  const block = editor.getBlock("table");
  return block?.type === "table" ? block.props.textAlignment : undefined;
}

it("aligns the table shell through native history without replacing its table, cells or resize wrapper", async () => {
  const editor = createEditor();
  await act(async () => root.render(<NoteEditorSurface editor={editor} onChange={() => undefined}/>));
  await vi.waitFor(() => expect(host.querySelector('[aria-label="表格操作"]')).not.toBeNull());
  const table = host.querySelector("table"), cell = table?.querySelector("td");
  const surface = table?.closest(".note-table-block-surface"), wrapper = table?.closest(".tableWrapper");
  const toolbar = host.querySelector('[aria-label="表格操作"]');
  expect(surface).not.toBeNull();
  expect(wrapper).not.toBeNull();
  expect(toolbar?.closest(".block-media-surface")).toBe(surface);
  expect(toolbar?.closest(".tableWrapper")).toBeNull();
  expect(toolbar?.closest(".tableWrapper-inner")).toBeNull();
  expect(host.querySelector(".note-table-caption-slot .block-caption")).toBeNull();
  await act(async () => button("表格对齐方式").click());
  await vi.waitFor(() => expect(document.querySelector('button[aria-label="右对齐"]')).not.toBeNull());
  const option = button("右对齐", document);
  expect(option.closest('[data-overlay-portal="popup"]')).not.toBeNull();
  await act(async () => option.click());
  expect(alignment(editor)).toBe("right");
  expect(host.querySelector(".note-table-block")?.getAttribute("data-text-alignment")).toBe("right");
  expect(host.querySelector("table")).toBe(table); expect(table?.querySelector("td")).toBe(cell);
  expect(table?.textContent).toBe("firstsecond");
  await act(async () => {expect(editor.undo()).toBe(true);});
  expect(alignment(editor)).toBe("left");
  expect(host.querySelector(".note-table-block")?.getAttribute("data-text-alignment")).toBe("left");
  expect(host.querySelector("table")).toBe(table);
  await act(async () => {expect(editor.redo()).toBe(true);});
  expect(alignment(editor)).toBe("right");
  expect(host.querySelector("table")).toBe(table);
});

it("keeps the floating table toolbar outside the horizontal scroll wrapper when a wide table scrolls", async () => {
  const editor = BlockNoteEditor.create({schema: baseBlockEditorSchema, initialContent: [{
    id: "wide-table", type: "table", props: {caption: ""},
    content: {type: "tableContent", headerRows: 1, rows: [
      {cells: ["标准术语", "中英对照", "禁用别名", "语境与定义", "缩写规则", "LaTeX宏"]},
      {cells: ["A", "B", "C", "D", "E", "F"]},
    ]},
  }]}) as unknown as typeof baseBlockEditorSchema.BlockNoteEditor;
  await act(async () => root.render(<NoteEditorSurface editor={editor} onChange={() => undefined}/>));
  await vi.waitFor(() => expect(host.querySelector('[aria-label="表格操作"]')).not.toBeNull());
  const surface = host.querySelector<HTMLElement>(".note-table-block-surface")!;
  const wrapper = host.querySelector<HTMLElement>(".tableWrapper")!;
  const slot = host.querySelector<HTMLElement>(".note-table-controls-slot")!;
  const toolbar = host.querySelector<HTMLElement>('[aria-label="表格操作"]')!;

  // Controls slot must be mounted on the non-scrolling surface as a sibling of `.tableWrapper`,
  // never inside `.tableWrapper`, otherwise horizontal scrolling shifts the toolbar with the table.
  expect(slot.parentElement).toBe(surface);
  expect(wrapper.parentElement).toBe(surface);
  expect(wrapper.contains(slot)).toBe(false);
  expect(wrapper.contains(toolbar)).toBe(false);
  expect(surface.classList.contains("block-media-surface")).toBe(true);
  expect(wrapper.classList.contains("block-media-surface")).toBe(false);

  // Horizontal scroll on `.tableWrapper` leaves the toolbar intact and interactive.
  wrapper.scrollLeft = 180;
  await act(async () => {wrapper.dispatchEvent(new Event("scroll"));});
  expect(wrapper.scrollLeft).toBe(180);
  expect(slot.parentElement).toBe(surface);
  expect(host.querySelector('[aria-label="表格操作"]')).toBe(toolbar);
  await act(async () => button("表格对齐方式").click());
  await vi.waitFor(() => expect(document.querySelector('button[aria-label="居中对齐"]')).not.toBeNull());
  await act(async () => button("居中对齐", document).click());
  const block = editor.getBlock("wide-table");
  expect(block?.type === "table" ? block.props.textAlignment : undefined).toBe("center");
});

it("preserves whole-table alignment in the portable document and exported HTML", async () => {
  const editor = createEditor();
  editor.updateBlock("table", {props: {textAlignment: "center", caption: "results"}});
  const saved = blockNoteToNoteDocument(notePageId("table-controls"), editor.document);
  const reopened = BlockNoteEditor.create({schema: baseBlockEditorSchema, initialContent: noteDocumentToBlockNote(saved)});
  expect(reopened.getBlock("table")?.props).toMatchObject({textAlignment: "center", caption: "results"});
  const html = editor.blocksToFullHTML();
  expect(html).toContain('data-text-alignment="center"');
  expect(html).toContain("results");
  const parsed = await editor.tryParseHTMLToBlocks(html);
  expect(parsed[0]?.props).toMatchObject({textAlignment: "center", caption: "results"});
});

it("removes shared table controls in read-only mode and keeps native table content", async () => {
  const editor = createEditor();
  await act(async () => root.render(<NoteEditorSurface editor={editor} readOnly onChange={() => undefined}/>));
  await vi.waitFor(() => expect(host.querySelector("table")?.textContent).toBe("firstsecond"));
  expect(host.querySelector('[aria-label="表格操作"]')).toBeNull();
  expect(host.querySelector(".note-table-caption-slot .block-caption")).toBeNull();
  expect(host.querySelector("table")?.textContent).toBe("firstsecond");
});
