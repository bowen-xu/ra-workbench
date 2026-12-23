import { FileBox } from "lucide-react";
import type { DefaultReactSuggestionItem } from "@blocknote/react";
import { filterSuggestionItems } from "@blocknote/core/extensions";
import type { NoteEmbedItem } from "@research-assistant/workbench-sdk/domain-capabilities";
import { buildNoteEditingItems, type NoteEditingSource, type NoteSlashItem } from "./noteEditingCommands";
import { loadNoteEmbedSources, type NoteEmbedSource } from "./noteEmbeds";

export const NOTE_EMBED_MENU_GROUP = "嵌入内容";

/** The `/` entries of a note surface for what was typed: its editing commands,
 * each embed kind that is listed and the host's own, by priority. A kind's
 * provider chooses where its entry stands; without a choice it comes last. */
export async function noteSurfaceSlashItems({ editor, query, embeds, additional, extensionItems = [], onChooseEmbed }: {
  readonly editor: NoteEditingSource;
  readonly query: string;
  /** Whether plugins' embed content may be inserted from this surface. */
  readonly embeds: boolean;
  readonly additional: readonly DefaultReactSuggestionItem[];
  readonly extensionItems?: readonly NoteSlashItem[];
  readonly onChooseEmbed: (source: NoteEmbedSource, blockId: string) => void;
}): Promise<DefaultReactSuggestionItem[]> {
  // Providers are read when the menu opens, so a plugin that became ready
  // after this editor mounted is listed as well.
  const embedItems = embeds ? buildNoteEmbedSlashItems(await loadNoteEmbedSources(), onChooseEmbed) : [];
  // The commands come first, so that an entry of a command's priority stands
  // after that whole group and not before its host's part.
  return filterSuggestionItems(noteSlashItemsByPriority([buildNoteEditingItems(editor), additional, extensionItems, embedItems]), query);
}

/** Puts the entries of several lists by priority, higher first, as the main
 * navigation does. The order is stable: an entry without a finite priority, as
 * every one that carries none, stands at zero, and entries of one priority
 * keep the order of their lists. */
export function noteSlashItemsByPriority(lists: readonly (readonly DefaultReactSuggestionItem[])[]): NoteSlashItem[] {
  const priorityOf = (item: NoteSlashItem): number => {
    const { priority } = item;
    return typeof priority === "number" && Number.isFinite(priority) ? priority : 0;
  };
  return lists.flat().sort((left, right) => priorityOf(right) - priorityOf(left));
}

/** A choice started from the `/` menu: the kind and where `/` was typed. */
export interface NoteEmbedInsertion {
  readonly source: NoteEmbedSource;
  readonly blockId: string;
}

/** The editor members the insertion needs. Hosts pass their real session. */
export interface NoteEmbedEditor {
  getTextCursorPosition(): { readonly block: { readonly id: string } };
  getBlock(id: string): { readonly type: string; readonly content: unknown; readonly children: readonly unknown[] } | undefined;
  updateBlock(id: string, block: { readonly type: "embed"; readonly props: { readonly kind: string; readonly targetId: string; readonly labelSnapshot: string } }): unknown;
  insertBlocks(blocks: readonly { readonly type: "embed"; readonly props: { readonly kind: string; readonly targetId: string; readonly labelSnapshot: string } }[], reference: string, placement: "after"): unknown;
}

/** One `/` menu entry per kind a provider offers, standing where the provider
 * said. The entry only starts the choice; the insertion happens once the user
 * picked content. */
export function buildNoteEmbedSlashItems(sources: readonly NoteEmbedSource[],
  onChoose: (source: NoteEmbedSource, blockId: string) => void): NoteSlashItem[] {
  return sources.map((source) => {
    const { priority } = source.menu ?? {};
    return {
      title: source.title,
      subtext: source.menu?.subtext ?? `插入${source.title}的引用`,
      aliases: [...(source.menu?.aliases ?? []), "embed", source.kind],
      group: source.menu?.group ?? NOTE_EMBED_MENU_GROUP,
      icon: <FileBox size={18} />,
      // A priority that is not a finite number places the entry like none.
      ...(typeof priority === "number" && Number.isFinite(priority) ? { priority } : {}),
      // Upstream types this callback without its argument and passes the editor.
      onItemClick: ((editor: NoteEmbedEditor) => { onChoose(source, editor.getTextCursorPosition().block.id); }) as unknown as () => void,
    };
  });
}

/** Puts the chosen content where `/` was typed. That paragraph is empty once the
 * menu consumed the query; text typed meanwhile is kept and the block goes after it.
 * A position that no longer exists falls back to the current cursor. */
export function insertNoteEmbed(editor: NoteEmbedEditor, source: NoteEmbedSource, item: NoteEmbedItem, blockId: string): void {
  const block = { type: "embed" as const, props: { kind: source.kind, targetId: item.targetId, labelSnapshot: item.title } };
  const current = editor.getBlock(blockId);
  const empty = current?.type === "paragraph" && Array.isArray(current.content) && current.content.length === 0 && current.children.length === 0;
  if (current !== undefined && empty) editor.updateBlock(blockId, block);
  else editor.insertBlocks([block], current === undefined ? editor.getTextCursorPosition().block.id : blockId, "after");
}
