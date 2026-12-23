// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { BlockNoteEditor } from "@blocknote/core";
import { TableHandlesExtension } from "@blocknote/core/extensions";
import { BlockNoteViewRaw, type GenericPopoverReference } from "@blocknote/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { baseBlockEditorSchema } from "./baseSchema";
import { blockEditorDefaults } from "./defaults";
import { NoteTableHandlesController } from "./NoteTableHandlesController";

interface CapturedPopover {
  readonly kind: string;
  readonly reference?: GenericPopoverReference;
  readonly whileElementsMounted?: (reference: unknown, floating: HTMLElement, update: () => void) => () => void;
}

const captured = vi.hoisted(() => ({
  popovers: [] as CapturedPopover[],
  state: undefined as Record<string, unknown> | undefined,
}));

vi.mock("@blocknote/react", async (original) => {
  const actual = await original<typeof import("@blocknote/react")>();
  return {
    ...actual,
    useExtensionState: (extension: unknown, ...args: unknown[]) =>
      extension === TableHandlesExtension
        ? captured.state
        : Reflect.apply(actual.useExtensionState, undefined, [extension, ...args]),
    GenericPopover: (props: {
      reference?: GenericPopoverReference;
      useFloatingOptions?: {
        placement?: string;
        whileElementsMounted?: (reference: unknown, floating: HTMLElement, update: () => void) => () => void;
      };
      children?: React.ReactNode;
    }) => {
      const kind = props.useFloatingOptions?.placement ?? "unknown";
      const existing = captured.popovers.findIndex((item) => item.kind === kind);
      const entry: CapturedPopover = {
        kind,
        reference: props.reference,
        whileElementsMounted: props.useFloatingOptions?.whileElementsMounted,
      };
      if (existing >= 0) captured.popovers[existing] = entry;
      else captured.popovers.push(entry);
      return null;
    },
  };
});

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  captured.popovers = [];
  captured.state = undefined;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("NoteTableHandlesController", () => {
  it("clips row, column, cell, and extend-bar references to the visible .tableWrapper viewport on wide-table scroll", async () => {
    const editor = BlockNoteEditor.create({
      ...blockEditorDefaults,
      schema: baseBlockEditorSchema,
      initialContent: [
        {
          id: "wide-table",
          type: "table",
          content: {
            type: "tableContent",
            headerRows: 1,
            rows: [
              { cells: ["标准术语", "中英对照", "禁用别名", "语境与定义", "缩写规则", "LaTeX宏"] },
              { cells: ["A", "B", "C", "D", "E", "F"] },
            ],
          },
        },
      ],
    });
    const block = editor.getBlock("wide-table")!;
    captured.state = {
      show: true,
      showAddOrRemoveRowsButton: true,
      showAddOrRemoveColumnsButton: true,
      block,
      rowIndex: 1,
      colIndex: 0,
      draggingState: undefined,
    };

    await act(async () => {
      root.render(
        <BlockNoteViewRaw editor={editor} formattingToolbar={false} sideMenu={false} tableHandles={false} slashMenu={false}>
          <NoteTableHandlesController />
        </BlockNoteViewRaw>,
      );
    });

    const wrapper = host.querySelector<HTMLElement>(".tableWrapper")!;
    const tbody = host.querySelector<HTMLElement>("tbody")!;
    const hoveredCell = tbody.querySelectorAll<HTMLElement>("tr")[1]!.querySelectorAll<HTMLElement>("td")[0]!;

    // Simulate a wide table scrolled horizontally to the right (scrollLeft = 90):
    // `.tableWrapper` spans [100, 700] while `tbody` spans [19, 1019] and col 0 spans [19, 169].
    wrapper.getBoundingClientRect = () => new DOMRect(100, 40, 600, 160);
    tbody.getBoundingClientRect = () => new DOMRect(19, 49, 1000, 110);
    hoveredCell.getBoundingClientRect = () => new DOMRect(19, 99, 150, 60);

    const byPlacement = (placement: string) =>
      captured.popovers.find((item) => item.kind === placement)?.reference;

    const rowRef = byPlacement("left");
    const colRef = byPlacement("top");
    const extendRowsRef = byPlacement("bottom");
    const cellRef = byPlacement("top-end");

    expect(rowRef && "getBoundingClientRect" in rowRef ? rowRef.getBoundingClientRect() : null).toMatchObject({
      x: 100,
      y: 99,
      width: 600,
      height: 60,
    });
    expect(extendRowsRef && "getBoundingClientRect" in extendRowsRef ? extendRowsRef.getBoundingClientRect() : null).toMatchObject({
      x: 100,
      y: 49,
      width: 600,
      height: 110,
    });
    expect(colRef && "getBoundingClientRect" in colRef ? colRef.getBoundingClientRect() : null).toMatchObject({
      x: 100,
      y: 49,
      width: 69,
      height: 110,
    });
    expect(cellRef && "getBoundingClientRect" in cellRef ? cellRef.getBoundingClientRect() : null).toMatchObject({
      x: 100,
      y: 99,
      width: 69,
      height: 60,
    });

    // Scrolling `.tableWrapper` hides unfrozen handles; scrolling an unrelated element does not.
    const hideSpy = vi.spyOn(editor.getExtension(TableHandlesExtension)!, "hideHandlesIfNotFrozen");
    const rowPopover = captured.popovers.find((item) => item.kind === "left")!;
    const cleanup = rowPopover.whileElementsMounted!(
      { contextElement: tbody, getBoundingClientRect: () => tbody.getBoundingClientRect() },
      document.createElement("div"),
      () => undefined,
    );

    const unrelated = document.createElement("div");
    document.body.append(unrelated);
    unrelated.dispatchEvent(new Event("scroll"));
    expect(hideSpy).not.toHaveBeenCalled();

    wrapper.dispatchEvent(new Event("scroll"));
    expect(hideSpy).toHaveBeenCalledTimes(1);

    cleanup();
    unrelated.remove();
  });
});
