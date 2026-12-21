// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { BlockNoteEditor } from "@blocknote/core";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import type { NotesGateway } from "@research-assistant/data/notes";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BlockEditor } from "../../../components/block-editor/BlockEditor";
import { useBlockHighlight } from "../../../components/block-editor/BlockHighlight";
import { BlockSetSelection } from "../../../components/block-editor/BlockSetSelection";
import { NotesProvider } from "../NotesClient";
import { noteEditorSchema, type NoteEditorInstance } from "./noteEditorSchema";

vi.hoisted(() => {
  if (!document.doctype) {
    document.insertBefore(document.implementation.createDocumentType("html", "", ""), document.documentElement);
  }
  Object.defineProperty(document, "compatMode", { configurable: true, value: "CSS1Compat" });
});

interface PageLinkPosition {
  readonly blockId: string;
  readonly pos: number;
  readonly nodeSize: number;
}

const gateway = new Proxy({}, {
  get(_target, key) {
    return async () => {
      throw new Error(`Unexpected note gateway call: ${String(key)}`);
    };
  },
}) as unknown as NotesGateway;

function createEditor(): NoteEditorInstance {
  return BlockNoteEditor.create({
    schema: noteEditorSchema,
    initialContent: [
      { id: "intro", type: "paragraph", content: "A" },
      { id: "link-1", type: "pageLink", props: { pageEntry: true, targetId: "", labelSnapshot: "01" } },
      { id: "before-mid", type: "paragraph", content: "B" },
      { id: "link-2", type: "pageLink", props: { pageEntry: true, targetId: "", labelSnapshot: "02" } },
      { id: "link-3", type: "pageLink", props: { pageEntry: true, targetId: "", labelSnapshot: "03" } },
      { id: "after-mid", type: "paragraph", content: "C" },
      { id: "link-4", type: "pageLink", props: { pageEntry: true, targetId: "", labelSnapshot: "04" } },
    ],
  });
}

function findParagraphTextPos(editor: NoteEditorInstance, blockId: string): number {
  let found: number | undefined;
  editor.prosemirrorView.state.doc.descendants((node, pos) => {
    if (found !== undefined) return false;
    if (node.type.isInGroup("bnBlock") && String(node.attrs.id ?? "") === blockId) {
      found = pos + 2;
      return false;
    }
    return true;
  });
  if (found === undefined) throw new Error(`Missing paragraph ${blockId}`);
  return found;
}

function collectPageLinkPositions(editor: NoteEditorInstance): Map<string, PageLinkPosition> {
  const positions = new Map<string, PageLinkPosition>();
  const doc = editor.prosemirrorView.state.doc;
  doc.descendants((node, pos) => {
    if (!node.type.isInGroup("bnBlock")) return true;
    const blockId = String(node.attrs.id ?? "");
    const firstChild = node.firstChild;
    if (firstChild?.type.name === "pageLink") {
      positions.set(blockId, { blockId, pos: pos + 1, nodeSize: firstChild.nodeSize });
    }
    return true;
  });
  return positions;
}

function findBlockNodeView(host: HTMLElement, blockId: string): HTMLElement {
  const element = host.querySelector<HTMLElement>(`[data-id="${blockId}"] .node-pageLink`);
  if (!element) throw new Error(`Missing pageLink node view for block ${blockId}`);
  return element;
}

async function flushSelectionFrames(): Promise<void> {
  await act(async () => {
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  });
}

describe("pageLink ReactNodeView selection sync", () => {
  let host: HTMLDivElement;
  let root: Root;
  let editor: NoteEditorInstance;
  let actions: ReturnType<typeof useBlockHighlight>;

  function Probe(): null {
    actions = useBlockHighlight();
    return null;
  }

  beforeEach(async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    editor = createEditor();
    await act(async () => {
      root.render(
        <NotesProvider gateway={gateway}>
          <BlockEditor editor={editor} onChange={() => {}}>
            <Probe />
          </BlockEditor>
        </NotesProvider>,
      );
    });
    await flushSelectionFrames();
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  it("does not highlight shifted pageLink blocks when a top TextSelection overlaps their stale mount positions", async () => {
    const initial = collectPageLinkPositions(editor);
    expect([...initial.keys()]).toEqual(["link-1", "link-2", "link-3", "link-4"]);

    const insertedText = "这是一段写在顶部的较长正文，用来将下方所有 pageLink 块的真实文档位置整体向后推移，并让顶部文字选区覆盖它们最初挂载时的旧偏移。";
    await act(async () => {
      editor.updateBlock("intro", { type: "paragraph", content: insertedText });
    });

    const shifted = collectPageLinkPositions(editor);
    const maxOldEnd = Math.max(...[...initial.values()].map(entry => entry.pos + entry.nodeSize));
    const minNewPos = Math.min(...[...shifted.values()].map(entry => entry.pos));
    expect(minNewPos).toBeGreaterThan(maxOldEnd);

    const view = editor.prosemirrorView;
    const from = Math.min(...[...initial.values()].map(entry => entry.pos));
    const to = maxOldEnd;
    expect(to).toBeLessThan(minNewPos);

    await act(async () => {
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, from, to)));
    });
    await flushSelectionFrames();

    expect(view.state.selection).toBeInstanceOf(TextSelection);
    for (const blockId of ["link-1", "link-2", "link-3", "link-4"]) {
      expect(findBlockNodeView(host, blockId).classList.contains("ProseMirror-selectednode")).toBe(false);
    }
  });

  it("applies and clears ProseMirror-selectednode at shifted live positions for NodeSelection and spanning selections", async () => {
    await act(async () => {
      editor.updateBlock("intro", {
        type: "paragraph",
        content: "顶部补充足够长的文字使后续页面链接块整体后移，验证真正选中新位置时高亮依然准确。",
      });
    });

    const shifted = collectPageLinkPositions(editor);
    const view = editor.prosemirrorView;

    const link2 = shifted.get("link-2")!;
    await act(async () => {
      view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, link2.pos)));
    });
    await flushSelectionFrames();

    expect(findBlockNodeView(host, "link-1").classList.contains("ProseMirror-selectednode")).toBe(false);
    expect(findBlockNodeView(host, "link-2").classList.contains("ProseMirror-selectednode")).toBe(true);
    expect(findBlockNodeView(host, "link-3").classList.contains("ProseMirror-selectednode")).toBe(false);
    expect(findBlockNodeView(host, "link-4").classList.contains("ProseMirror-selectednode")).toBe(false);

    const spanFrom = findParagraphTextPos(editor, "before-mid");
    const spanTo = findParagraphTextPos(editor, "after-mid");
    await act(async () => {
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, spanFrom, spanTo)));
    });
    await flushSelectionFrames();

    expect(findBlockNodeView(host, "link-1").classList.contains("ProseMirror-selectednode")).toBe(false);
    expect(findBlockNodeView(host, "link-2").classList.contains("ProseMirror-selectednode")).toBe(true);
    expect(findBlockNodeView(host, "link-3").classList.contains("ProseMirror-selectednode")).toBe(true);
    expect(findBlockNodeView(host, "link-4").classList.contains("ProseMirror-selectednode")).toBe(false);

    await act(async () => {
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 3)));
    });
    await flushSelectionFrames();

    for (const blockId of ["link-1", "link-2", "link-3", "link-4"]) {
      expect(findBlockNodeView(host, blockId).classList.contains("ProseMirror-selectednode")).toBe(false);
    }
  });

  it("does not highlight intervening unselected pageLink blocks under a disjoint multi-range BlockSetSelection", async () => {
    await act(async () => {
      actions.select(["link-1", "link-4"]);
    });
    await flushSelectionFrames();

    const selection = editor.prosemirrorView.state.selection;
    expect(selection).toBeInstanceOf(BlockSetSelection);
    expect(selection.ranges).toHaveLength(2);

    expect(findBlockNodeView(host, "link-1").classList.contains("ProseMirror-selectednode")).toBe(true);
    expect(findBlockNodeView(host, "link-2").classList.contains("ProseMirror-selectednode")).toBe(false);
    expect(findBlockNodeView(host, "link-3").classList.contains("ProseMirror-selectednode")).toBe(false);
    expect(findBlockNodeView(host, "link-4").classList.contains("ProseMirror-selectednode")).toBe(true);
  });
});
