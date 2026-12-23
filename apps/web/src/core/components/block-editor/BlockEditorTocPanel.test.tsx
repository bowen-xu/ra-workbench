// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { BlockNoteEditor } from "@blocknote/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NoteTocExtensionContext } from "@research-assistant/workbench-sdk/domain-capabilities";
import { baseBlockEditorSchema } from "./baseSchema";
import { BlockEditor } from "./BlockEditor";
import { NoteEditorExtensionsProvider } from "./NoteEditorExtensionsContext";
import { NoteEditorSurface } from "./NoteEditorSurface";
import { extractBlockEditorToc } from "./blockEditorToc";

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
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function createEditor(initialContent?: readonly Record<string, unknown>[]) {
  return BlockNoteEditor.create({
    schema: baseBlockEditorSchema,
    ...(initialContent ? { initialContent } : {}),
  }) as unknown as typeof baseBlockEditorSchema.BlockNoteEditor;
}

describe("BlockEditorTocPanel & extractBlockEditorToc", () => {
  it("extracts H1-H4 outline in pre-order, ignoring documentTitle and computing relative depth", () => {
    const blocks = [
      { id: "title-1", type: "documentTitle", content: "Ignored Document Title", children: [] },
      {
        id: "h2-a",
        type: "heading",
        props: { level: 2 },
        content: [
          { type: "text", text: "Section ", styles: {} },
          { type: "inlineExtension", props: { extensionId: "sample.token", extensionLabel: "Token", payloadJson: "{}", fallbackText: "One" } },
        ],
        children: [
          { id: "h3-a", type: "heading", props: { level: 3 }, content: "Nested Child", children: [] },
        ],
      },
      { id: "p1", type: "paragraph", content: "Paragraph", children: [] },
      { id: "h4-a", type: "heading", props: { level: 4 }, content: "Deep Heading", children: [] },
    ];
    expect(extractBlockEditorToc(blocks)).toEqual([
      { id: "h2-a", level: 2, text: "Section One", depth: 0 },
      { id: "h3-a", level: 3, text: "Nested Child", depth: 1 },
      { id: "h4-a", level: 4, text: "Deep Heading", depth: 2 },
    ]);
  });

  it("renders headings, tracks active heading on selection, scrolls on click, and collapses/expands", async () => {
    const editor = createEditor([
      { id: "h1", type: "heading", props: { level: 1 }, content: "Introduction" },
      { id: "p1", type: "paragraph", content: "Body one" },
      { id: "h2", type: "heading", props: { level: 2 }, content: "Methods" },
      { id: "p2", type: "paragraph", content: "Body two" },
    ]);

    await act(async () => {
      root.render(<BlockEditor editor={editor} toc onChange={() => undefined} />);
    });

    const panel = document.querySelector<HTMLElement>(".block-editor-toc-panel");
    expect(panel).not.toBeNull();
    const items = [...document.querySelectorAll<HTMLButtonElement>("[data-toc-heading-id]")];
    expect(items.map(item => item.textContent)).toEqual(["Introduction", "Methods"]);
    expect(items[0]?.getAttribute("aria-current")).toBe("location");

    const h2Element = host.querySelector<HTMLElement>('[data-id="h2"]')!;
    const scrollIntoView = vi.fn();
    h2Element.scrollIntoView = scrollIntoView;

    await act(async () => {
      items[1]!.click();
    });
    expect(scrollIntoView).toHaveBeenCalledOnce();
    expect(items[1]?.getAttribute("aria-current")).toBe("location");

    // Moving editor selection back to p1 switches active heading back to h1.
    await act(async () => {
      editor.setTextCursorPosition("p1", "start");
    });
    expect(items[0]?.getAttribute("aria-current")).toBe("location");

    // Collapse & expand toggle.
    const collapseBtn = document.querySelector<HTMLButtonElement>('[data-toc-toggle="true"]')!;
    await act(async () => {
      collapseBtn.click();
    });
    expect(document.querySelector(".block-editor-toc-panel")).toBeNull();
    const expandBtn = document.querySelector<HTMLButtonElement>('[data-toc-toggle="true"]')!;
    expect(expandBtn.getAttribute("aria-expanded")).toBe("false");
    await act(async () => {
      expandBtn.click();
    });
    expect(document.querySelector(".block-editor-toc-panel")).not.toBeNull();

    // Synchronous outline update when heading is added.
    await act(async () => {
      editor.insertBlocks([{ id: "h3", type: "heading", props: { level: 2 }, content: "Results" }], "p2", "after");
    });
    expect([...document.querySelectorAll("[data-toc-heading-id]")].map(el => el.textContent)).toEqual([
      "Introduction",
      "Methods",
      "Results",
    ]);
  });

  it("hides TOC when ancestor retained container is hidden/inert and restores when active", async () => {
    const editor = createEditor([
      { id: "h1", type: "heading", props: { level: 1 }, content: "Tab Heading" },
    ]);

    const renderRetained = (active: boolean) => root.render(
      <div className="retained-note-editor" hidden={!active} inert={!active}>
        <NoteEditorSurface editor={editor} toc onChange={() => undefined} />
      </div>,
    );

    await act(async () => renderRetained(false));

    expect(document.querySelector(".block-editor-toc-panel")).toBeNull();
    expect(document.querySelector('[data-toc-toggle="true"]')).toBeNull();

    await act(async () => renderRetained(true));

    expect(document.querySelector(".block-editor-toc-panel")).not.toBeNull();
  });

  it("shifts TOC downward to avoid overlapping an open BlockEditorSearchBar popover", async () => {
    const editor = createEditor([
      { id: "h1", type: "heading", props: { level: 1 }, content: "Heading" },
    ]);

    const searchPopover = document.createElement("div");
    searchPopover.className = "block-editor-search-popover";
    vi.spyOn(searchPopover, "getBoundingClientRect").mockReturnValue({
      top: 10,
      bottom: 84,
      left: 400,
      right: 836,
      width: 436,
      height: 74,
      x: 400,
      y: 10,
      toJSON: () => ({}),
    });
    document.body.append(searchPopover);

    await act(async () => {
      root.render(<NoteEditorSurface editor={editor} toc onChange={() => undefined} />);
    });

    const panel = document.querySelector<HTMLElement>(".block-editor-toc-panel")!;
    expect(parseFloat(panel.style.top)).toBeGreaterThanOrEqual(92);
    searchPopover.remove();
  });

  it("ignores SearchBar popovers belonging to a different floating-window/dialog scope", async () => {
    const editor = createEditor([
      { id: "h1", type: "heading", props: { level: 1 }, content: "Heading" },
    ]);

    const floatingWindow = document.createElement("div");
    floatingWindow.className = "note-floating-window";
    const foreignPopover = document.createElement("div");
    foreignPopover.className = "block-editor-search-popover";
    vi.spyOn(foreignPopover, "getBoundingClientRect").mockReturnValue({
      top: 10,
      bottom: 120,
      left: 400,
      right: 836,
      width: 436,
      height: 110,
      x: 400,
      y: 10,
      toJSON: () => ({}),
    });
    floatingWindow.append(foreignPopover);
    document.body.append(floatingWindow);

    await act(async () => {
      root.render(<NoteEditorSurface editor={editor} toc onChange={() => undefined} />);
    });

    const panel = document.querySelector<HTMLElement>(".block-editor-toc-panel")!;
    expect(parseFloat(panel.style.top)).toBe(16);
    floatingWindow.remove();
  });

  it("renders injected top and bottom TOC sections by priority and isolates throwing sections", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const seenContexts: NoteTocExtensionContext[] = [];
    const editor = createEditor([
      { id: "h1", type: "heading", props: { level: 1 }, content: "Heading One" },
    ]);

    await act(async () => {
      root.render(
        <NoteEditorExtensionsProvider
          tocExtensions={[
            {
              id: "sample.top-low",
              title: "Top Low",
              placement: "top",
              priority: 10,
              render: () => <div data-toc-widget="top-low">Top Low Body</div>,
            },
            {
              id: "sample.top-high",
              title: "Top High",
              placement: "top",
              priority: 50,
              render: (ctx) => {
                seenContexts.push(ctx);
                return <div data-toc-widget="top-high">{`Headings:${ctx.headings.length}`}</div>;
              },
            },
            {
              id: "sample.bottom-broken",
              title: "Broken Section",
              placement: "bottom",
              priority: 100,
              render: () => {
                throw new Error("toc_section_boom");
              },
            },
            {
              id: "sample.bottom-ok",
              title: "Bottom OK",
              placement: "bottom",
              priority: 20,
              render: () => <div data-toc-widget="bottom-ok">Bottom OK Body</div>,
            },
          ]}
        >
          <NoteEditorSurface editor={editor} documentId="note-toc-1" extensions={false} toc onChange={() => undefined} />
        </NoteEditorExtensionsProvider>,
      );
    });

    const renderedSections = [...document.querySelectorAll<HTMLElement>("[data-toc-section-id]")].map(
      el => el.dataset.tocSectionId,
    );
    expect(renderedSections).toEqual(["sample.top-high", "sample.top-low", "sample.bottom-ok"]);
    expect(document.querySelector(".block-editor-toc-panel__section-error")?.textContent).toContain("Broken Section");
    expect(document.querySelector('[data-toc-widget="top-high"]')?.textContent).toBe("Headings:1");
    expect(seenContexts.at(-1)?.documentId).toBe("note-toc-1");

    // Passing toc={false} suppresses TOC rendering completely.
    await act(async () => {
      root.render(<NoteEditorSurface editor={editor} toc={false} onChange={() => undefined} />);
    });
    expect(document.querySelector(".block-editor-toc-panel")).toBeNull();
    expect(document.querySelector('[data-toc-toggle="true"]')).toBeNull();

    consoleError.mockRestore();
  });

  it("positions the floating TOC panel below a sticky workspace header inside the scroll container", async () => {
    const editor = createEditor([{ id: "h1", type: "heading", props: { level: 1 }, content: "Overview" }]);
    const scrollContainer = document.createElement("div");
    scrollContainer.style.overflowY = "auto";
    vi.spyOn(scrollContainer, "getBoundingClientRect").mockReturnValue({
      top: 37,
      bottom: 837,
      left: 320,
      right: 1280,
      width: 960,
      height: 800,
      x: 320,
      y: 37,
      toJSON: () => ({}),
    });
    const header = document.createElement("header");
    header.className = "workbench-workspace-header";
    vi.spyOn(header, "getBoundingClientRect").mockReturnValue({
      top: 37,
      bottom: 77,
      left: 320,
      right: 1280,
      width: 960,
      height: 40,
      x: 320,
      y: 37,
      toJSON: () => ({}),
    });
    const editorHost = document.createElement("div");
    await act(async () => root.unmount());
    scrollContainer.append(header, editorHost);
    host.append(scrollContainer);
    root = createRoot(editorHost);

    await act(async () => {
      root.render(<NoteEditorSurface editor={editor} extensions={false} toc onChange={() => undefined} />);
    });

    const panel = document.querySelector<HTMLElement>(".block-editor-toc-panel");
    expect(panel).not.toBeNull();
    // Header ends at 37 + 40 = 77; TOC must start at >= 77 + 8 = 85px instead of 37 + 16 = 53px.
    expect(Number.parseInt(panel!.style.top, 10)).toBeGreaterThanOrEqual(85);

    // Clicking a heading scrolls with sticky header clearance (40px header + 16px breathing room = 56px).
    const headingEl = editorHost.querySelector<HTMLElement>('[data-id="h1"]');
    expect(headingEl).not.toBeNull();
    scrollContainer.scrollTop = 100;
    vi.spyOn(headingEl!, "getBoundingClientRect").mockReturnValue({
      top: 437,
      bottom: 473,
      left: 360,
      right: 900,
      width: 540,
      height: 36,
      x: 360,
      y: 437,
      toJSON: () => ({}),
    });
    const scrollToSpy = vi.spyOn(scrollContainer, "scrollTo").mockImplementation(() => undefined);
    const tocBtn = panel!.querySelector<HTMLButtonElement>("button.block-editor-toc-panel__item");
    expect(tocBtn).not.toBeNull();
    await act(async () => tocBtn!.click());
    // scrollTop (100) + (target.top 437 - container.top 37) - (40 + 16) = 444.
    expect(scrollToSpy).toHaveBeenCalledWith({ top: 444, behavior: "smooth" });
  });
});
