import {
  getNodeById,
  type BlockSchema,
  type DefaultInlineContentSchema,
  type DefaultStyleSchema,
  type InlineContentSchema,
  type StyleSchema,
} from "@blocknote/core";
import { TableHandlesExtension } from "@blocknote/core/extensions";
import {
  ExtendButton,
  GenericPopover,
  TableCellButton,
  TableHandle,
  useBlockNoteEditor,
  useExtensionState,
  type ExtendButtonProps,
  type FloatingUIOptions,
  type GenericPopoverReference,
  type TableCellButtonProps,
  type TableHandleProps,
} from "@blocknote/react";
import { useCallback, useLayoutEffect, useMemo, useState, type FC } from "react";
import {
  clampHorizontalCoord,
  visibleTableCellRect,
  visibleTableRect,
} from "./tableViewportGeometry";

type FloatingOptions = NonNullable<FloatingUIOptions["useFloatingOptions"]>;
type FloatingMiddleware = Exclude<NonNullable<FloatingOptions["middleware"]>[number], null | undefined | false>;
type WhileElementsMounted = NonNullable<FloatingOptions["whileElementsMounted"]>;

const rowHandleOffset: FloatingMiddleware = {
  name: "table-row-handle-offset",
  fn: ({ x }) => ({ x: x + 10 }),
};

const colHandleOffset: FloatingMiddleware = {
  name: "table-col-handle-offset",
  fn: ({ y }) => ({ y: y + 12 }),
};

const cellHandleOffset: FloatingMiddleware = {
  name: "table-cell-handle-offset",
  fn: ({ x, y }) => ({ x: x - 1, y: y + 15 }),
};

const matchReferenceWidth: FloatingMiddleware = {
  name: "table-extend-rows-width",
  fn: ({ rects, elements }) => {
    const width = `${rects.reference.width}px`;
    if (elements.floating.style.width === width) return {};
    elements.floating.style.width = width;
    return { reset: { rects: true } };
  },
};

const matchReferenceHeight: FloatingMiddleware = {
  name: "table-extend-columns-height",
  fn: ({ rects, elements }) => {
    const height = `${rects.reference.height}px`;
    if (elements.floating.style.height === height) return {};
    elements.floating.style.height = height;
    return { reset: { rects: true } };
  },
};

/** Viewport-aware replacement for BlockNote's `TableHandlesController`.
 * Clips table/cell reference rects to the owning `.tableWrapper` horizontal scroll
 * viewport so wide tables never leak row/column handles or extend bars outside
 * the visible table frame, while hiding unfrozen handles on ancestor scroll. */
export function NoteTableHandlesController<
  I extends InlineContentSchema = DefaultInlineContentSchema,
  S extends StyleSchema = DefaultStyleSchema,
>(props: {
  readonly tableCellHandle?: FC<TableCellButtonProps>;
  readonly tableHandle?: FC<TableHandleProps>;
  readonly extendButton?: FC<ExtendButtonProps>;
  readonly portalElement?: HTMLElement | null;
}): React.JSX.Element | null {
  const editor = useBlockNoteEditor<BlockSchema, I, S>();
  const [mounted, setMounted] = useState(() => Boolean(editor.domElement));
  useLayoutEffect(() => {
    const sync = () => setMounted(Boolean(editor.domElement));
    sync();
    return editor.onMount(sync);
  }, [editor]);
  const [onlyShownElement, setOnlyShownElement] = useState<
    | "rowTableHandle"
    | "columnTableHandle"
    | "tableCellHandle"
    | "extendRowsButton"
    | "extendColumnsButton"
    | undefined
  >();
  const state = useExtensionState(TableHandlesExtension);

  const references = useMemo<{
    tableReference?: GenericPopoverReference;
    cellReference?: GenericPopoverReference;
    rowReference?: GenericPopoverReference;
    columnReference?: GenericPopoverReference;
  }>(() => {
    if (state === undefined || !mounted || !editor.domElement) return {};
    const nodePosInfo = getNodeById(state.block.id, editor.prosemirrorState.doc);
    if (!nodePosInfo) return {};

    const tableBeforePos = nodePosInfo.posBeforeNode + 1;
    const tableElement = editor.prosemirrorView.domAtPos(tableBeforePos + 1).node;
    if (!(tableElement instanceof Element)) return {};

    const next: {
      tableReference?: GenericPopoverReference;
      cellReference?: GenericPopoverReference;
      rowReference?: GenericPopoverReference;
      columnReference?: GenericPopoverReference;
    } = {
      tableReference: {
        element: tableElement,
        getBoundingClientRect: () => visibleTableRect(tableElement),
      },
    };

    if (state.rowIndex === undefined || state.colIndex === undefined) {
      return next;
    }

    const tableContentPos = editor.prosemirrorState.doc.resolve(tableBeforePos + 1);
    if (state.rowIndex < 0 || state.rowIndex >= tableContentPos.parent.childCount) {
      return next;
    }
    const rowBeforePos = tableContentPos.posAtIndex(state.rowIndex);
    const rowContentPos = editor.prosemirrorState.doc.resolve(rowBeforePos + 1);
    if (state.colIndex < 0 || state.colIndex >= rowContentPos.parent.childCount) {
      return next;
    }
    const cellBeforePos = rowContentPos.posAtIndex(state.colIndex);
    const cellElement = editor.prosemirrorView.domAtPos(cellBeforePos + 1).node;
    if (!(cellElement instanceof Element)) return next;

    next.cellReference = {
      element: cellElement,
      getBoundingClientRect: () => visibleTableCellRect(cellElement, tableElement),
    };
    next.rowReference = {
      element: tableElement,
      getBoundingClientRect: () => {
        const tableRect = visibleTableRect(tableElement);
        const cellRect = cellElement.getBoundingClientRect();
        return new DOMRect(
          tableRect.x,
          state.draggingState?.draggedCellOrientation === "row"
            ? state.draggingState.mousePos - cellRect.height / 2
            : cellRect.y,
          tableRect.width,
          cellRect.height,
        );
      },
    };
    next.columnReference = {
      element: tableElement,
      getBoundingClientRect: () => {
        const tableRect = visibleTableRect(tableElement);
        const cellRect = visibleTableCellRect(cellElement, tableElement);
        return new DOMRect(
          state.draggingState?.draggedCellOrientation === "col"
            ? clampHorizontalCoord(state.draggingState.mousePos, tableRect) - cellRect.width / 2
            : cellRect.x,
          tableRect.y,
          cellRect.width,
          tableRect.height,
        );
      },
    };

    return next;
  }, [editor, mounted, state]);

  // Hide unfrozen handles when any ancestor (including `.tableWrapper` horizontal
  // scroll or the outer editor scroll container) scrolls. Frozen handles (open menu)
  // remain open and stay clamped via GenericPopover's built-in `autoUpdate`.
  const whileElementsMounted = useCallback<WhileElementsMounted>(
    (reference) => {
      const context = "contextElement" in reference ? reference.contextElement : reference;
      if (!(context instanceof Element)) return () => undefined;
      const doc = context.ownerDocument;
      const onScroll = (event: Event) => {
        const target = event.target;
        if (
          target === doc ||
          target === doc.defaultView ||
          (target instanceof Node && target.contains(context))
        ) {
          editor.getExtension(TableHandlesExtension)?.hideHandlesIfNotFrozen();
        }
      };
      doc.addEventListener("scroll", onScroll, { capture: true, passive: true });
      return () => {
        doc.removeEventListener("scroll", onScroll, { capture: true });
      };
    },
    [editor],
  );

  const floatingUIOptions = useMemo<
    | {
        rowTableHandle: FloatingUIOptions;
        columnTableHandle: FloatingUIOptions;
        tableCellHandle: FloatingUIOptions;
        extendRowsButton: FloatingUIOptions;
        extendColumnsButton: FloatingUIOptions;
      }
    | undefined
  >(
    () =>
      state !== undefined
        ? {
            rowTableHandle: {
              useFloatingOptions: {
                open:
                  state.show &&
                  state.rowIndex !== undefined &&
                  (!onlyShownElement || onlyShownElement === "rowTableHandle"),
                placement: "left",
                middleware: [rowHandleOffset],
                whileElementsMounted,
              },
              focusManagerProps: { disabled: true },
              elementProps: { style: { zIndex: 10 } },
            },
            columnTableHandle: {
              useFloatingOptions: {
                open:
                  state.show &&
                  state.colIndex !== undefined &&
                  (!onlyShownElement || onlyShownElement === "columnTableHandle"),
                placement: "top",
                middleware: [colHandleOffset],
                whileElementsMounted,
              },
              focusManagerProps: { disabled: true },
              elementProps: { style: { zIndex: 10 } },
            },
            tableCellHandle: {
              useFloatingOptions: {
                open:
                  state.show &&
                  state.rowIndex !== undefined &&
                  state.colIndex !== undefined &&
                  (!onlyShownElement || onlyShownElement === "tableCellHandle"),
                placement: "top-end",
                middleware: [cellHandleOffset],
                whileElementsMounted,
              },
              focusManagerProps: { disabled: true },
              elementProps: { style: { zIndex: 10 } },
            },
            extendRowsButton: {
              useFloatingOptions: {
                open:
                  state.show &&
                  state.showAddOrRemoveRowsButton &&
                  (!onlyShownElement || onlyShownElement === "extendRowsButton"),
                placement: "bottom",
                whileElementsMounted,
                middleware: [matchReferenceWidth],
              },
              focusManagerProps: { disabled: true },
              elementProps: { style: { zIndex: 10 } },
            },
            extendColumnsButton: {
              useFloatingOptions: {
                open:
                  state.show &&
                  state.showAddOrRemoveColumnsButton &&
                  (!onlyShownElement || onlyShownElement === "extendColumnsButton"),
                placement: "right",
                whileElementsMounted,
                middleware: [matchReferenceHeight],
              },
              focusManagerProps: { disabled: true },
              elementProps: { style: { zIndex: 10 } },
            },
          }
        : undefined,
    [onlyShownElement, state, whileElementsMounted],
  );

  if (!state) return null;

  const TableHandleComponent = props.tableHandle ?? TableHandle;
  const ExtendButtonComponent = props.extendButton ?? ExtendButton;
  const TableCellHandleComponent = props.tableCellHandle ?? TableCellButton;

  const portalProp = props.portalElement !== undefined ? { portalElement: props.portalElement } : {};

  return (
    <>
      <GenericPopover
        {...(references.rowReference ? { reference: references.rowReference } : {})}
        {...portalProp}
        {...floatingUIOptions?.rowTableHandle}
      >
        {state.show &&
          state.rowIndex !== undefined &&
          (!onlyShownElement || onlyShownElement === "rowTableHandle") && (
            <TableHandleComponent
              orientation="row"
              hideOtherElements={(hide) =>
                setOnlyShownElement(hide ? "rowTableHandle" : undefined)
              }
            />
          )}
      </GenericPopover>
      <GenericPopover
        {...(references.columnReference ? { reference: references.columnReference } : {})}
        {...portalProp}
        {...floatingUIOptions?.columnTableHandle}
      >
        {state.show &&
          state.colIndex !== undefined &&
          (!onlyShownElement || onlyShownElement === "columnTableHandle") && (
            <TableHandleComponent
              orientation="column"
              hideOtherElements={(hide) =>
                setOnlyShownElement(hide ? "columnTableHandle" : undefined)
              }
            />
          )}
      </GenericPopover>
      <GenericPopover
        {...(references.cellReference ? { reference: references.cellReference } : {})}
        {...portalProp}
        {...floatingUIOptions?.tableCellHandle}
      >
        {state.show &&
          state.rowIndex !== undefined &&
          state.colIndex !== undefined &&
          (!onlyShownElement || onlyShownElement === "tableCellHandle") && (
            <TableCellHandleComponent
              hideOtherElements={(hide) =>
                setOnlyShownElement(hide ? "tableCellHandle" : undefined)
              }
            />
          )}
      </GenericPopover>
      <GenericPopover
        {...(references.tableReference ? { reference: references.tableReference } : {})}
        {...portalProp}
        {...floatingUIOptions?.extendRowsButton}
      >
        {state.show &&
          state.showAddOrRemoveRowsButton &&
          (!onlyShownElement || onlyShownElement === "extendRowsButton") && (
            <ExtendButtonComponent
              orientation="addOrRemoveRows"
              hideOtherElements={(hide) =>
                setOnlyShownElement(hide ? "extendRowsButton" : undefined)
              }
            />
          )}
      </GenericPopover>
      <GenericPopover
        {...(references.tableReference ? { reference: references.tableReference } : {})}
        {...portalProp}
        {...floatingUIOptions?.extendColumnsButton}
      >
        {state.show &&
          state.showAddOrRemoveColumnsButton &&
          (!onlyShownElement || onlyShownElement === "extendColumnsButton") && (
            <ExtendButtonComponent
              orientation="addOrRemoveColumns"
              hideOtherElements={(hide) =>
                setOnlyShownElement(hide ? "extendColumnsButton" : undefined)
              }
            />
          )}
      </GenericPopover>
    </>
  );
}
