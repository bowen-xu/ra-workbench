import type { NoteBlockV1, NoteDocumentV1 } from "@research-assistant/core/notes";
import type { NoteEmbedDocument, NoteEmbedPlacement, NoteEmbedProvider } from "@research-assistant/workbench-sdk/domain-capabilities";
import { loadNoteEmbedSources, type NoteEmbedSource } from "../../../components/block-editor/noteEmbeds";
import { notify } from "../../../services/notifications";

export type NoteEmbedNotice = "saved" | "deleted" | "closed";

/** The embed blocks of a document, grouped by the kind that names their provider. */
export function noteEmbedPlacements(document: NoteDocumentV1): ReadonlyMap<string, readonly NoteEmbedPlacement[]> {
  const placements = new Map<string, NoteEmbedPlacement[]>();
  const visit = (blocks: readonly NoteBlockV1[]): void => {
    for (const block of blocks) {
      if (block.content.kind === "embed" && block.content.targetId !== "") {
        const group = placements.get(block.content.embedKind) ?? [];
        group.push({ blockId: block.id, targetId: block.content.targetId, labelSnapshot: block.content.labelSnapshot });
        placements.set(block.content.embedKind, group);
      }
      visit(block.children);
    }
  };
  visit(document.blocks);
  return placements;
}

function failureMessage(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}

/** Tells every provider about a note that holds its content. A hook that fails
 * is reported against its plugin and never fails the save, close or deletion. */
export async function notifyNoteEmbeds(notice: NoteEmbedNotice, document: NoteDocumentV1,
  removal?: { readonly permanent: boolean }): Promise<void> {
  const placements = noteEmbedPlacements(document);
  if (placements.size === 0) return;
  const reports: Promise<void>[] = [];
  for (const source of await loadNoteEmbedSources()) {
    const embeds = placements.get(source.kind);
    if (embeds === undefined) continue;
    const provider: NoteEmbedProvider = source.provider;
    const note: NoteEmbedDocument = { pageId: document.pageId, embeds };
    const call = notice === "saved" ? provider.onSaved?.(note)
      : notice === "closed" ? provider.onClosed?.(note)
      : removal && provider.onDeleted?.(note, removal);
    if (call === undefined) continue;
    reports.push(Promise.resolve(call).catch((reason: unknown) => {
      // One message per plugin and notice: a hook that keeps failing replaces
      // its earlier report instead of stacking a new one on every save.
      notify.error(`note_embed_notice_failed：插件 ${source.pluginId} 的${source.title}未能处理笔记 ${document.pageId} 的${{ saved: "保存", deleted: "删除", closed: "关闭" }[notice]}通知：${failureMessage(reason)}`,
        { id: `note-embed-notice:${source.pluginId}:${notice}` });
    }));
  }
  await Promise.all(reports);
}
