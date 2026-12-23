import { createElement, Fragment, isValidElement } from "react";
import { closeHistory } from "@tiptap/pm/history";
import { TextSelection, type Transaction } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import type {
  NoteEditorExtensionPack,
  NoteExtensionEditorHandle,
  NoteExtensionNodeOccurrence,
  NoteExtensionUnavailableNotice,
  NoteSlashCommandContribution,
} from "@research-assistant/workbench-sdk/domain-capabilities";
import { CapabilityServiceError } from "../../runtime/plugins/capabilityServices";
import type { BlockTreeNode } from "./blockSelectionRoots";
import { documentBodyBlocks } from "./documentTitlePolicy";
import type { NoteSlashItem } from "./noteEditingCommands";

export const NOTE_EDITOR_EXTENSIONS_CAPABILITY = "note.editor-extensions";
export const NOTE_EDITOR_EXTENSIONS_VERSION = 1;

export interface CapturedExtensionCursor {
  readonly documentId: string | undefined;
  readonly blockId: string;
  readonly anchorPos: number;
}

export interface NoteExtensionEditorBridge {
  readonly document: readonly BlockTreeNode[];
  readonly isEditable: boolean;
  readonly prosemirrorView: EditorView;
  getTextCursorPosition(): { readonly block: { readonly id: string } };
  getBlock(id: string): {
    readonly id: string;
    readonly type: string;
    readonly content: unknown;
    readonly children: readonly unknown[];
  } | undefined;
  onChange(callback: () => void): () => void;
  insertInlineContent(content: unknown, options?: { readonly updateSelection?: boolean }): void;
  insertBlocks(blocks: readonly unknown[], referenceBlock: string, placement?: "before" | "after"): readonly { readonly id: string }[];
  updateBlock(blockToUpdate: string, update: unknown): { readonly id: string } | undefined;
  removeBlocks(blocksToRemove: readonly string[]): void;
  transact<T>(fn: (tr: Transaction) => T): T;
  focus(): void;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function collectInlineItems(
  items: unknown,
  blockId: string,
  result: NoteExtensionNodeOccurrence[],
): void {
  if (!Array.isArray(items)) return;
  for (const raw of items) {
    const item = asRecord(raw);
    if (item.type !== "inlineExtension") continue;
    const props = asRecord(item.props);
    const extensionId = typeof props.extensionId === "string" ? props.extensionId : "";
    if (!extensionId) continue;
    result.push({
      blockId,
      kind: "inline",
      extensionId,
      extensionLabel: typeof props.extensionLabel === "string" ? props.extensionLabel : "扩展内容",
      payloadJson: typeof props.payloadJson === "string" ? props.payloadJson : "{}",
      fallbackText: typeof props.fallbackText === "string" ? props.fallbackText : "",
      orderIndex: result.length,
    });
  }
}

/** Walks the editor document tree in pre-order to produce a deterministic,
 * synchronous projection of all inline and block extension occurrences. */
export function collectExtensionOccurrences(
  blocks: readonly BlockTreeNode[],
): readonly NoteExtensionNodeOccurrence[] {
  const result: NoteExtensionNodeOccurrence[] = [];
  const visit = (nodes: readonly BlockTreeNode[]): void => {
    for (const node of nodes) {
      const record = node as unknown as Record<string, unknown>;
      const type = typeof record.type === "string" ? record.type : "";
      const props = asRecord(record.props);
      if (type === "extensionBlock") {
        const extensionId = typeof props.extensionId === "string" ? props.extensionId : "";
        if (extensionId) {
          result.push({
            blockId: node.id,
            kind: "block",
            extensionId,
            extensionLabel: typeof props.extensionLabel === "string" ? props.extensionLabel : "扩展块",
            payloadJson: typeof props.payloadJson === "string" ? props.payloadJson : "{}",
            fallbackText: typeof props.fallbackText === "string" ? props.fallbackText : "",
            orderIndex: result.length,
          });
        }
      } else if (type === "table") {
        const content = asRecord(record.content);
        if (Array.isArray(content.rows)) {
          for (const rawRow of content.rows) {
            const row = asRecord(rawRow);
            if (!Array.isArray(row.cells)) continue;
            for (const rawCell of row.cells) {
              if (Array.isArray(rawCell)) collectInlineItems(rawCell, node.id, result);
              else collectInlineItems(asRecord(rawCell).content, node.id, result);
            }
          }
        }
      } else {
        collectInlineItems(record.content, node.id, result);
      }
      if (Array.isArray(node.children) && node.children.length > 0) {
        visit(node.children);
      }
    }
  };
  visit(documentBodyBlocks(blocks));
  return result;
}

export function sameExtensionOccurrences(
  left: readonly NoteExtensionNodeOccurrence[],
  right: readonly NoteExtensionNodeOccurrence[],
): boolean {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i++) {
    const a = left[i]!;
    const b = right[i]!;
    if (
      a.blockId !== b.blockId
      || a.kind !== b.kind
      || a.extensionId !== b.extensionId
      || a.extensionLabel !== b.extensionLabel
      || a.payloadJson !== b.payloadJson
      || a.fallbackText !== b.fallbackText
      || a.orderIndex !== b.orderIndex
    ) {
      return false;
    }
  }
  return true;
}

function findBlockInlineBounds(
  doc: EditorView["state"]["doc"],
  blockId: string,
): { readonly from: number; readonly to: number } | undefined {
  let found: { from: number; to: number } | undefined;
  doc.descendants((node, pos) => {
    if (found) return false;
    if (node.attrs?.id === blockId) {
      node.forEach((child, offset) => {
        if (!found && child.isTextblock) {
          const start = pos + 1 + offset + 1;
          found = { from: start, to: start + child.content.size };
        }
      });
      return false;
    }
    return true;
  });
  return found;
}

export function createNoteExtensionEditorHandle({
  editor,
  getDocumentId,
  isReadOnly,
  isMounted = () => true,
  capturedCursor,
}: {
  readonly editor: NoteExtensionEditorBridge;
  readonly getDocumentId: () => string | undefined;
  readonly isReadOnly: () => boolean;
  readonly isMounted?: () => boolean;
  readonly capturedCursor?: CapturedExtensionCursor | undefined;
}): NoteExtensionEditorHandle {
  const isWritable = (): boolean => isMounted() && !isReadOnly() && editor.isEditable;
  return {
    get documentId() {
      return getDocumentId();
    },
    get readOnly() {
      return !isWritable();
    },
    getTextCursorPosition: () => editor.getTextCursorPosition(),
    getBlock: (id) => editor.getBlock(id),
    insertInlineExtension: (node, options) => {
      if (!isWritable()) return;
      if (capturedCursor && capturedCursor.documentId !== getDocumentId()) return;
      const targetBlockId = options?.blockId ?? capturedCursor?.blockId;
      if (targetBlockId !== undefined) {
        const block = editor.getBlock(targetBlockId);
        if (!block) return;
        const view = editor.prosemirrorView;
        const bounds = findBlockInlineBounds(view.state.doc, targetBlockId);
        if (!bounds) return;
        const preserveCapturedAnchor = capturedCursor !== undefined
          && (options?.blockId === undefined || options.blockId === capturedCursor.blockId);
        const desired = preserveCapturedAnchor ? capturedCursor.anchorPos : bounds.to;
        const clamped = Math.max(bounds.from, Math.min(bounds.to, desired));
        view.dispatch(
          view.state.tr.setSelection(TextSelection.create(view.state.doc, clamped)).setMeta("addToHistory", false),
        );
      }
      const inlineNode = {
        type: "inlineExtension" as const,
        props: {
          extensionId: node.extensionId,
          extensionLabel: node.extensionLabel,
          payloadJson: node.payloadJson,
          fallbackText: node.fallbackText,
        },
      };
      const items = options?.appendSpace ? [inlineNode, " "] : [inlineNode];
      editor.transact((transaction) => { closeHistory(transaction); });
      editor.insertInlineContent(items, { updateSelection: true });
      editor.transact((transaction) => { closeHistory(transaction); });
      editor.focus();
    },
    insertBlockExtension: (node, options) => {
      if (!isWritable()) return "";
      if (capturedCursor && capturedCursor.documentId !== getDocumentId()) return "";
      const targetBlockId = options?.blockId ?? capturedCursor?.blockId ?? editor.getTextCursorPosition().block.id;
      const current = editor.getBlock(targetBlockId);
      if (!current) return "";
      const placement = options?.placement ?? "replaceEmpty";
      const blockPayload = {
        type: "extensionBlock" as const,
        props: {
          extensionId: node.extensionId,
          extensionLabel: node.extensionLabel,
          payloadJson: node.payloadJson,
          fallbackText: node.fallbackText,
        },
      };
      const isEmpty = current.type === "paragraph"
        && Array.isArray(current.content)
        && current.content.length === 0
        && current.children.length === 0;
      editor.transact((transaction) => { closeHistory(transaction); });
      let resultingId = "";
      if (placement === "replaceEmpty" && isEmpty) {
        const updated = editor.updateBlock(targetBlockId, blockPayload);
        resultingId = updated?.id ?? targetBlockId;
      } else {
        const inserted = editor.insertBlocks(
          [blockPayload],
          targetBlockId,
          placement === "before" ? "before" : "after",
        );
        resultingId = inserted[0]?.id ?? "";
      }
      editor.transact((transaction) => { closeHistory(transaction); });
      editor.focus();
      return resultingId;
    },
    removeBlock: (blockId) => {
      if (!isWritable()) return;
      if (!editor.getBlock(blockId)) return;
      editor.transact((transaction) => { closeHistory(transaction); });
      editor.removeBlocks([blockId]);
      editor.transact((transaction) => { closeHistory(transaction); });
    },
    focus: () => {
      if (isMounted()) editor.focus();
    },
  };
}

export function normalizeCommandExecutionFailure(
  command: NoteSlashCommandContribution,
  reason: unknown,
): NoteExtensionUnavailableNotice {
  const isCapabilityEnded = reason instanceof CapabilityServiceError && reason.code === "plugin_capability_ended"
    || (typeof reason === "object" && reason !== null && (reason as { code?: unknown }).code === "plugin_capability_ended");
  if (isCapabilityEnded) {
    return {
      extensionId: command.id,
      kind: "command",
      title: command.title,
      message: `扩展命令「${command.title}」不可用（所属插件未启用或已卸载）`,
      reason: "provider_unavailable",
    };
  }
  return {
    extensionId: command.id,
    kind: "command",
    title: command.title,
    message: reason instanceof Error && reason.message ? reason.message : `扩展命令「${command.title}」执行失败`,
    reason: "execution_failed",
  };
}

export function buildExtensionSlashItems({
  packs,
  editor,
  getDocumentId,
  isReadOnly,
  isMounted,
  onCommandUnavailable,
}: {
  readonly packs: readonly NoteEditorExtensionPack[];
  readonly editor: NoteExtensionEditorBridge;
  readonly getDocumentId: () => string | undefined;
  readonly isReadOnly: () => boolean;
  readonly isMounted: () => boolean;
  readonly onCommandUnavailable: (notice: NoteExtensionUnavailableNotice) => void;
}): NoteSlashItem[] {
  const items: NoteSlashItem[] = [];
  for (const pack of packs) {
    for (const command of pack.slashCommands ?? []) {
      const priority = typeof command.priority === "number" && Number.isFinite(command.priority)
        ? command.priority
        : undefined;
      const icon = command.icon === undefined || command.icon === null || typeof command.icon === "boolean"
        ? undefined
        : isValidElement(command.icon)
          ? command.icon
          : createElement(Fragment, null, command.icon);
      items.push({
        title: command.title,
        ...(command.subtext === undefined ? {} : { subtext: command.subtext }),
        ...(command.aliases === undefined ? {} : { aliases: [...command.aliases] }),
        group: command.group ?? "扩展",
        ...(icon === undefined ? {} : { icon }),
        ...(priority === undefined ? {} : { priority }),
        onItemClick: () => {
          const documentId = getDocumentId();
          const readOnly = isReadOnly() || !editor.isEditable;
          try {
            const availability = command.isAvailable?.({ documentId, readOnly });
            if (availability && !availability.available) {
              onCommandUnavailable(availability.notice);
              return;
            }
          } catch (reason) {
            onCommandUnavailable(normalizeCommandExecutionFailure(command, reason));
            return;
          }
          const blockId = editor.getTextCursorPosition().block.id;
          const anchorPos = editor.prosemirrorView.state.selection.from;
          const handle = createNoteExtensionEditorHandle({
            editor,
            getDocumentId,
            isReadOnly,
            isMounted,
            capturedCursor: { documentId, blockId, anchorPos },
          });
          try {
            const result = command.onExecute(handle);
            if (result && typeof (result as Promise<void>).then === "function") {
              void (result as Promise<void>).catch((reason) => {
                onCommandUnavailable(normalizeCommandExecutionFailure(command, reason));
              });
            }
          } catch (reason) {
            onCommandUnavailable(normalizeCommandExecutionFailure(command, reason));
          }
        },
      });
    }
  }
  return items;
}
