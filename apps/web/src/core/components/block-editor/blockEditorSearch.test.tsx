// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { BlockNoteEditor } from "@blocknote/core";
import { TextSelection } from "@tiptap/pm/state";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BlockEditor } from "./BlockEditor";
import { BlockEditorSearchBar } from "./BlockEditorSearchBar";
import { BlockSetSelection } from "./BlockSetSelection";
import {
  findDocumentMatches,
  getBlockEditorSearchState,
  replaceActiveSearchMatch,
  replaceAllSearchMatches,
  requestActiveBlockEditorSearch,
} from "./blockEditorSearch";
import { NoteFloatingWindow, type NoteWindowSession } from "../note-window/NoteFloatingWindow";
import { NotePageToolbar } from "../../features/notes/workspace/NotePageToolbar";

function setInputValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function keydown(target: EventTarget, key: string, init: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}

describe("block editor in-note search", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    document.body.replaceChildren();
    vi.unstubAllGlobals();
  });

  function createSampleEditor() {
    return BlockNoteEditor.create({
      initialContent: [
        { id: "h1", type: "heading", content: "Note Overview" },
        {
          id: "p1",
          type: "paragraph",
          content: [
            { type: "text", text: "A ", styles: {} },
            { type: "text", text: "no", styles: { bold: true } },
            { type: "text", text: "te inside notebook and NOTE.", styles: {} },
          ],
        },
        { id: "c1", type: "codeBlock", content: "const note = 'note';" },
      ],
    });
  }

  it("finds matches across inline marks, headings and code blocks with case-sensitive and whole-word filters", () => {
    const engine = createSampleEditor();
    const doc = engine.prosemirrorView.state.doc;

    const all = findDocumentMatches(doc, { query: "note", caseSensitive: false, wholeWord: false });
    // Matches: "Note" (heading), "note" (bold+plain), "note" in "notebook", "NOTE", "note" x2 in codeBlock = 6
    expect(all).toHaveLength(6);

    const caseSensitive = findDocumentMatches(doc, { query: "Note", caseSensitive: true, wholeWord: false });
    expect(caseSensitive).toHaveLength(1);

    const wholeWord = findDocumentMatches(doc, { query: "note", caseSensitive: false, wholeWord: true });
    // Excludes "notebook": 5 matches remain
    expect(wholeWord).toHaveLength(5);

    const exact = findDocumentMatches(doc, { query: "note", caseSensitive: true, wholeWord: true });
    // "note" (bold+plain) and "note" x2 in codeBlock = 3
    expect(exact).toHaveLength(3);
  });

  it("highlights matches via ProseMirror decorations without mutating document or HBS save callbacks, and updates after edits", async () => {
    const engine = createSampleEditor();
    const onChange = vi.fn();
    const scrollSpy = vi.fn();
    Element.prototype.scrollIntoView = scrollSpy;

    await act(async () => {
      root.render(
        <BlockEditor editor={engine} onChange={onChange}>
          <BlockEditorSearchBar editor={engine} />
        </BlockEditor>,
      );
    });

    const editorDom = engine.domElement!;
    await act(async () => { keydown(editorDom, "f", { metaKey: true }); });

    const input = document.querySelector<HTMLInputElement>('[role="search"] input');
    expect(document.querySelectorAll('[role="search"]')).toHaveLength(1);
    expect(input).not.toBeNull();
    expect(document.activeElement).toBe(input);
    expect(document.querySelector(".editor-search-bar")?.getAttribute("data-has-status")).toBe("false");
    expect(document.querySelector<HTMLElement>(".editor-search-status")?.hidden).toBe(true);

    await act(async () => { setInputValue(input!, "note"); });

    // View-only decorations: onChange must not fire.
    // 6 logical matches (one spans bold+plain inline marks, producing 7 DOM spans).
    expect(onChange).not.toHaveBeenCalled();
    const matchIndices = new Set(
      [...editorDom.querySelectorAll<HTMLElement>(".block-editor-search-match")]
        .map(element => element.dataset.searchMatchIndex),
    );
    expect(matchIndices.size).toBe(6);
    expect(editorDom.querySelectorAll(".block-editor-search-match-active")).toHaveLength(1);
    expect(document.querySelector(".editor-search-status")?.textContent).toBe("1 / 6");
    expect(scrollSpy).toHaveBeenCalled();

    // Navigate forward via Enter and Cmd+G, backward via Shift+Enter and Shift+Cmd+G.
    await act(async () => { keydown(input!, "Enter"); });
    expect(document.querySelector(".editor-search-status")?.textContent).toBe("2 / 6");
    await act(async () => { keydown(input!, "g", { metaKey: true }); });
    expect(document.querySelector(".editor-search-status")?.textContent).toBe("3 / 6");
    await act(async () => { keydown(input!, "Enter", { shiftKey: true }); });
    expect(document.querySelector(".editor-search-status")?.textContent).toBe("2 / 6");
    await act(async () => { keydown(input!, "g", { metaKey: true, shiftKey: true }); });
    expect(document.querySelector(".editor-search-status")?.textContent).toBe("1 / 6");
    // Wrap around backward to last match.
    await act(async () => { keydown(input!, "Enter", { shiftKey: true }); });
    expect(document.querySelector(".editor-search-status")?.textContent).toBe("6 / 6");

    // Toggle case sensitivity and whole word (preserves anchor on the last match in codeBlock).
    const caseBtn = document.querySelector<HTMLButtonElement>('button[aria-label="区分大小写"]')!;
    const wordBtn = document.querySelector<HTMLButtonElement>('button[aria-label="全词匹配"]')!;
    await act(async () => { caseBtn.click(); });
    expect(caseBtn.getAttribute("aria-pressed")).toBe("true");
    expect(document.querySelector(".editor-search-status")?.textContent).toBe("4 / 4");
    await act(async () => { wordBtn.click(); });
    expect(wordBtn.getAttribute("aria-pressed")).toBe("true");
    expect(document.querySelector(".editor-search-status")?.textContent).toBe("3 / 3");

    // Edit document: matches and decorations update automatically.
    await act(async () => {
      engine.updateBlock("c1", { content: "const x = 1;" });
    });
    expect(document.querySelector(".editor-search-status")?.textContent).toBe("1 / 1");
    expect(new Set([...editorDom.querySelectorAll<HTMLElement>(".block-editor-search-match")].map(el => el.dataset.searchMatchIndex)).size).toBe(1);

    // No-match state renders an icon + ControlHint instead of text while preserving role="status" and aria-label.
    await act(async () => { setInputValue(input!, "nonexistent-term"); });
    const emptyStatus = document.querySelector<HTMLElement>('.editor-search-status[role="status"]')!;
    expect(emptyStatus.hidden).toBe(false);
    expect(emptyStatus.textContent).toBe("");
    expect(emptyStatus.getAttribute("aria-label")).toBe("无结果");
    expect(emptyStatus.dataset.statusMode).toBe("icon");
    expect(emptyStatus.querySelector("svg")).not.toBeNull();
    const originalElementsFromPoint = document.elementsFromPoint;
    document.elementsFromPoint = () => [];
    try {
      await act(async () => {
        emptyStatus.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
        emptyStatus.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
      });
      await vi.waitFor(() => expect(document.querySelector('[role="tooltip"]')?.textContent).toBe("无结果"));
    } finally {
      document.elementsFromPoint = originalElementsFromPoint;
    }
    expect(document.querySelector<HTMLButtonElement>('button[aria-label="上一项"]')?.disabled).toBe(true);
    expect(document.querySelector<HTMLButtonElement>('button[aria-label="下一项"]')?.disabled).toBe(true);

    // Close via Escape removes decorations and search panel.
    await act(async () => { keydown(input!, "Escape"); });
    expect(document.querySelector('[role="search"]')).toBeNull();
    expect(editorDom.querySelectorAll(".block-editor-search-match")).toHaveLength(0);
    expect(getBlockEditorSearchState(engine.prosemirrorView.state).open).toBe(false);
  });

  it("prefills single-line selection on Cmd/Ctrl+F and works in read-only mode", async () => {
    const engine = createSampleEditor();
    await act(async () => {
      root.render(
        <BlockEditor editor={engine} onChange={() => undefined} readOnly>
          <BlockEditorSearchBar editor={engine} />
        </BlockEditor>,
      );
    });

    const view = engine.prosemirrorView;
    const matches = findDocumentMatches(view.state.doc, { query: "Overview", caseSensitive: true, wholeWord: true });
    expect(matches).toHaveLength(1);
    await act(async () => {
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, matches[0]!.from, matches[0]!.to)));
    });

    await act(async () => { keydown(engine.domElement!, "f", { ctrlKey: true }); });
    const input = document.querySelector<HTMLInputElement>('[role="search"] input');
    expect(input?.value).toBe("Overview");
    expect(document.querySelector(".editor-search-status")?.textContent).toBe("1 / 1");
    expect(engine.domElement!.querySelectorAll(".block-editor-search-match-active")).toHaveLength(1);
  });

  it("isolates inactive retained editors (hidden/inert) from shortcuts and auto-closes when hidden", async () => {
    const hiddenEngine = BlockNoteEditor.create({
      initialContent: [{ id: "h", type: "paragraph", content: "alpha hidden" }],
    });
    const activeEngine = BlockNoteEditor.create({
      initialContent: [{ id: "a", type: "paragraph", content: "alpha active" }],
    });

    const renderTabs = (active: "first" | "second") => root.render(<>
      <div className="retained-note-editor" hidden={active !== "first"} inert={active !== "first"}>
        <BlockEditor editor={hiddenEngine} onChange={() => undefined}>
          <BlockEditorSearchBar editor={hiddenEngine} />
        </BlockEditor>
      </div>
      <div className="retained-note-editor" hidden={active !== "second"} inert={active !== "second"}>
        <BlockEditor editor={activeEngine} onChange={() => undefined}>
          <BlockEditorSearchBar editor={activeEngine} />
        </BlockEditor>
      </div>
    </>);

    await act(async () => renderTabs("second"));

    // Cmd+F on document body must open only the active editor's search, never the hidden one.
    await act(async () => { keydown(document.body, "f", { metaKey: true }); });
    expect(getBlockEditorSearchState(hiddenEngine.prosemirrorView.state).open).toBe(false);
    expect(getBlockEditorSearchState(activeEngine.prosemirrorView.state).open).toBe(true);

    // Switching away hides the second tab; its search bar auto-closes so no orphan popup remains.
    await act(async () => renderTabs("first"));
    expect(getBlockEditorSearchState(activeEngine.prosemirrorView.state).open).toBe(false);
    expect(document.querySelector('[role="search"]')).toBeNull();

    // Toolbar request helper targets the currently active editor.
    await act(async () => { expect(requestActiveBlockEditorSearch()).toBe(true); });
    expect(getBlockEditorSearchState(hiddenEngine.prosemirrorView.state).open).toBe(true);
    expect(getBlockEditorSearchState(activeEngine.prosemirrorView.state).open).toBe(false);
  });

  it("layers Escape inside NoteFloatingWindow: closes search first, then closes the floating window", async () => {
    const engine = createSampleEditor();
    const session: NoteWindowSession = {
      prepareClose: vi.fn(async () => true),
      openTab: vi.fn(async () => true),
      dismiss: vi.fn(),
      reportError: vi.fn(),
      beginOperation: vi.fn(() => true),
      endOperation: vi.fn(),
    };

    await act(async () => {
      root.render(
        <NoteFloatingWindow
          identity="reading-1"
          title="阅读笔记"
          label="阅读笔记编辑面板"
          closeLabel="关闭阅读笔记"
          resizeLabel="阅读笔记"
          session={session}
        >
          <BlockEditor editor={engine} onChange={() => undefined}>
            <BlockEditorSearchBar editor={engine} />
          </BlockEditor>
        </NoteFloatingWindow>,
      );
    });

    const editorDom = engine.domElement!;
    await act(async () => { keydown(editorDom, "f", { metaKey: true }); });
    expect(document.querySelector('[role="search"]')).not.toBeNull();
    expect(document.querySelector('.block-editor[data-search-open="true"]')).not.toBeNull();

    // Escape while focus is inside the editor body must close search first, NOT the floating window.
    await act(async () => { keydown(editorDom, "Escape"); });
    expect(document.querySelector('[role="search"]')).toBeNull();
    expect(session.dismiss).not.toHaveBeenCalled();

    // Second Escape closes the floating window.
    await act(async () => { keydown(editorDom, "Escape"); });
    expect(session.dismiss).toHaveBeenCalledOnce();
  });

  it("layers Escape with multi-block selection: clears block selection before closing search", async () => {
    const engine = createSampleEditor();
    await act(async () => {
      root.render(
        <BlockEditor editor={engine} onChange={() => undefined}>
          <BlockEditorSearchBar editor={engine} />
        </BlockEditor>,
      );
    });

    const editorDom = engine.domElement!;
    await act(async () => { keydown(editorDom, "f", { metaKey: true }); });
    expect(getBlockEditorSearchState(engine.prosemirrorView.state).open).toBe(true);

    // Establish multi-block selection while search is open.
    await act(async () => {
      const view = engine.prosemirrorView;
      const selection = BlockSetSelection.create(view.state.doc, ["h1", "p1"], view.state.selection.anchor);
      view.dispatch(view.state.tr.setSelection(selection));
    });
    expect(engine.prosemirrorView.state.selection).toBeInstanceOf(BlockSetSelection);

    // First Escape clears multi-block selection while keeping search open.
    await act(async () => { keydown(editorDom, "Escape"); });
    expect(engine.prosemirrorView.state.selection).not.toBeInstanceOf(BlockSetSelection);
    expect(getBlockEditorSearchState(engine.prosemirrorView.state).open).toBe(true);

    // Second Escape closes search.
    await act(async () => { keydown(editorDom, "Escape"); });
    expect(getBlockEditorSearchState(engine.prosemirrorView.state).open).toBe(false);
  });

  it("opens active editor search from NotePageToolbar button", async () => {
    const engine = createSampleEditor();
    await act(async () => {
      root.render(
        <div>
          <NotePageToolbar
            saveStatus="saved"
            saveMessage={undefined}
            favorite={false}
            onFavoriteChange={() => undefined}
          >
            <button type="button">noop</button>
          </NotePageToolbar>
          <BlockEditor editor={engine} onChange={() => undefined}>
            <BlockEditorSearchBar editor={engine} />
          </BlockEditor>
        </div>,
      );
    });

    const searchBtn = host.querySelector<HTMLButtonElement>('button[aria-label="在笔记中查找"]');
    expect(searchBtn).not.toBeNull();
    await act(async () => { searchBtn!.click(); });
    expect(getBlockEditorSearchState(engine.prosemirrorView.state).open).toBe(true);
    expect(document.querySelector('[role="search"] input')).not.toBeNull();
  });

  it("replaces active match via toggleable replace row, advances without looping on self-matching text, and supports undo", async () => {
    const engine = BlockNoteEditor.create({
      initialContent: [
        { id: "p1", type: "paragraph", content: "note one and note two" },
      ],
    });
    const onChange = vi.fn();

    await act(async () => {
      root.render(
        <BlockEditor editor={engine} onChange={onChange}>
          <BlockEditorSearchBar editor={engine} />
        </BlockEditor>,
      );
    });

    await act(async () => { keydown(engine.domElement!, "f", { metaKey: true }); });
    const searchInput = document.querySelector<HTMLInputElement>('input[aria-label="查找内容"]')!;
    const expandBtn = document.querySelector<HTMLButtonElement>('button[aria-label="展开替换"]')!;
    const replaceRow = document.querySelector<HTMLElement>(".editor-search-replace-row")!;
    expect(expandBtn.getAttribute("aria-expanded")).toBe("false");
    expect(replaceRow.hidden).toBe(true);

    await act(async () => { expandBtn.click(); });
    expect(expandBtn.getAttribute("aria-expanded")).toBe("true");
    expect(replaceRow.hidden).toBe(false);

    const replaceInput = document.querySelector<HTMLInputElement>('input[aria-label="替换为"]')!;
    await act(async () => { setInputValue(searchInput, "note"); });
    // Suffix self-matching replacement ("note" -> "mynote") has match.to === nextFrom
    // and must still advance to the next match instead of looping in place.
    await act(async () => { setInputValue(replaceInput, "mynote"); });
    expect(document.querySelector(".editor-search-status")?.textContent).toBe("1 / 2");

    await act(async () => { keydown(replaceInput, "Enter"); });
    expect(engine.prosemirrorView.state.doc.textContent).toBe("mynote one and note two");
    expect(onChange).toHaveBeenCalled();
    expect(document.querySelector(".editor-search-status")?.textContent).toBe("2 / 2");

    // Replacing the second match updates it as well and wraps back to match 1.
    await act(async () => { document.querySelector<HTMLButtonElement>('button[aria-label="替换"]')!.click(); });
    expect(engine.prosemirrorView.state.doc.textContent).toBe("mynote one and mynote two");
    expect(document.querySelector(".editor-search-status")?.textContent).toBe("1 / 2");

    // Normal ProseMirror history: undo restores the document.
    await act(async () => { engine.undo(); });
    expect(engine.prosemirrorView.state.doc.textContent).not.toBe("mynote one and mynote two");
  });

  it("replaces all matches in a single undoable transaction while preserving bold, italic, and link marks", async () => {
    const engine = BlockNoteEditor.create({
      initialContent: [
        {
          id: "p1",
          type: "paragraph",
          content: [
            { type: "text", text: "Plain ", styles: {} },
            { type: "text", text: "term", styles: { bold: true } },
            { type: "text", text: " and ", styles: {} },
            { type: "text", text: "term", styles: { italic: true } },
            { type: "text", text: " and ", styles: {} },
            { type: "link", href: "https://example.com/spec", content: [{ type: "text", text: "term", styles: {} }] },
          ],
        },
        { id: "p2", type: "paragraph", content: "Another term here." },
      ],
    });
    const onChange = vi.fn();

    await act(async () => {
      root.render(
        <BlockEditor editor={engine} onChange={onChange}>
          <BlockEditorSearchBar editor={engine} />
        </BlockEditor>,
      );
    });

    // Open with macOS Cmd+Option+F (simulating Option+F producing "ƒ" with code "KeyF").
    await act(async () => { keydown(engine.domElement!, "ƒ", { metaKey: true, altKey: true, code: "KeyF" }); });
    const replaceRow = document.querySelector<HTMLElement>(".editor-search-replace-row")!;
    expect(replaceRow.hidden).toBe(false);

    const searchInput = document.querySelector<HTMLInputElement>('input[aria-label="查找内容"]')!;
    const replaceInput = document.querySelector<HTMLInputElement>('input[aria-label="替换为"]')!;
    await act(async () => { setInputValue(searchInput, "term"); });
    await act(async () => { setInputValue(replaceInput, "concept"); });
    expect(document.querySelector(".editor-search-status")?.textContent).toBe("1 / 4");

    onChange.mockClear();
    await act(async () => { keydown(replaceInput, "Enter", { metaKey: true }); });

    expect(onChange).toHaveBeenCalledTimes(1);
    const replacedStatus = document.querySelector<HTMLElement>('.editor-search-status[role="status"]')!;
    expect(replacedStatus.textContent).toBe("");
    expect(replacedStatus.getAttribute("aria-label")).toBe("无结果");
    expect(replacedStatus.dataset.statusMode).toBe("icon");
    expect(replacedStatus.querySelector("svg")).not.toBeNull();

    const p1 = engine.getBlock("p1")!;
    expect(p1.content).toEqual([
      { type: "text", text: "Plain ", styles: {} },
      { type: "text", text: "concept", styles: { bold: true } },
      { type: "text", text: " and ", styles: {} },
      { type: "text", text: "concept", styles: { italic: true } },
      { type: "text", text: " and ", styles: {} },
      { type: "link", href: "https://example.com/spec", content: [{ type: "text", text: "concept", styles: {} }] },
    ]);
    expect(engine.getBlock("p2")!.content).toEqual([{ type: "text", text: "Another concept here.", styles: {} }]);

    // Single undo restores all 4 replacements at once.
    await act(async () => { engine.undo(); });
    expect(engine.prosemirrorView.state.doc.textContent).toContain("Plain term and term and term");
    expect(engine.prosemirrorView.state.doc.textContent).toContain("Another term here.");
    expect(document.querySelector(".editor-search-status")?.textContent).toBe("1 / 4");
  });

  it("supports Ctrl+H for replace on Windows/Linux without hijacking macOS Cmd+H", async () => {
    const engine = createSampleEditor();
    await act(async () => {
      root.render(
        <BlockEditor editor={engine} onChange={() => undefined}>
          <BlockEditorSearchBar editor={engine} />
        </BlockEditor>,
      );
    });

    // Cmd+H must NOT be intercepted so macOS Hide App keeps working.
    let cmdHEvent!: KeyboardEvent;
    await act(async () => { cmdHEvent = keydown(engine.domElement!, "h", { metaKey: true }); });
    expect(cmdHEvent.defaultPrevented).toBe(false);
    expect(getBlockEditorSearchState(engine.prosemirrorView.state).open).toBe(false);

    // Ctrl+H opens search with replace expanded.
    let ctrlHEvent!: KeyboardEvent;
    await act(async () => { ctrlHEvent = keydown(engine.domElement!, "h", { ctrlKey: true }); });
    expect(ctrlHEvent.defaultPrevented).toBe(true);
    expect(getBlockEditorSearchState(engine.prosemirrorView.state).open).toBe(true);
    expect(document.querySelector<HTMLElement>(".editor-search-replace-row")?.hidden).toBe(false);
  });

  it("hides replace controls and blocks replacement in read-only or locked mode", async () => {
    const engine = BlockNoteEditor.create({
      initialContent: [{ id: "p1", type: "paragraph", content: "locked note text" }],
    });
    const onChange = vi.fn();

    const renderMode = (readOnly: boolean) => root.render(
      <BlockEditor editor={engine} onChange={onChange} readOnly={readOnly}>
        <BlockEditorSearchBar editor={engine} readOnly={readOnly} />
      </BlockEditor>,
    );

    await act(async () => renderMode(true));

    // Replace shortcut opens plain find only, with no replace toggle or row rendered.
    await act(async () => { keydown(engine.domElement!, "h", { ctrlKey: true }); });
    const searchInput = document.querySelector<HTMLInputElement>('input[aria-label="查找内容"]')!;
    await act(async () => { setInputValue(searchInput, "note"); });
    expect(document.querySelector(".editor-search-expand")).toBeNull();
    expect(document.querySelector(".editor-search-replace-row")).toBeNull();
    expect(document.querySelector('button[aria-label="替换"]')).toBeNull();
    expect(document.querySelector('button[aria-label="全部替换"]')).toBeNull();

    // Direct helper calls must also refuse to mutate a read-only view.
    expect(replaceActiveSearchMatch(engine.prosemirrorView, "changed")).toBe(false);
    expect(replaceAllSearchMatches(engine.prosemirrorView, "changed")).toBe(0);
    expect(engine.prosemirrorView.state.doc.textContent).toBe("locked note text");
    expect(onChange).not.toHaveBeenCalled();

    // Unlocking enables replace; re-locking (e.g. conflict lock) collapses and hides it again.
    await act(async () => renderMode(false));
    const expandBtn = document.querySelector<HTMLButtonElement>(".editor-search-expand")!;
    await act(async () => { expandBtn.click(); });
    expect(document.querySelector<HTMLElement>(".editor-search-replace-row")?.hidden).toBe(false);

    await act(async () => renderMode(true));
    expect(document.querySelector(".editor-search-expand")).toBeNull();
    expect(document.querySelector(".editor-search-replace-row")).toBeNull();
  });

  it("recalls find history with ArrowUp and ArrowDown across reopen", async () => {
    const engine = createSampleEditor();
    await act(async () => {
      root.render(
        <BlockEditor editor={engine} onChange={() => undefined}>
          <BlockEditorSearchBar editor={engine} />
        </BlockEditor>,
      );
    });

    await act(async () => { keydown(engine.domElement!, "f", { metaKey: true }); });
    const searchInput = document.querySelector<HTMLInputElement>('input[aria-label="查找内容"]')!;
    await act(async () => { setInputValue(searchInput, "Overview"); });
    await act(async () => { keydown(searchInput, "Enter"); });
    await act(async () => { setInputValue(searchInput, "note"); });
    await act(async () => { keydown(searchInput, "Escape"); });

    await act(async () => { keydown(engine.domElement!, "f", { metaKey: true }); });
    const reopenedInput = document.querySelector<HTMLInputElement>('input[aria-label="查找内容"]')!;
    await act(async () => { setInputValue(reopenedInput, "draft"); });
    await act(async () => { keydown(reopenedInput, "ArrowUp"); });
    expect(reopenedInput.value).toBe("note");
    await act(async () => { keydown(reopenedInput, "ArrowUp"); });
    expect(reopenedInput.value).toBe("Overview");
    await act(async () => { keydown(reopenedInput, "ArrowDown"); });
    expect(reopenedInput.value).toBe("note");
    await act(async () => { keydown(reopenedInput, "ArrowDown"); });
    expect(reopenedInput.value).toBe("draft");
  });
});
