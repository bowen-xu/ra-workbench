import type {AgentContextSelection} from "@research-assistant/core/agent";
import type {NoteLink, NotePage, ReadingNoteBlock} from "@research-assistant/core/notes";

/** Reading and whole-source notes share their source's managed context scope.
 * The recommendation gateway resolves the current label and validates availability. */
export function noteContextCandidate(page: NotePage, reading: ReadingNoteBlock | undefined, links: readonly NoteLink[]): AgentContextSelection {
  const source = reading?.pageId === page.id ? reading.source : undefined;
  const sourceId = source?.sourceId ?? page.sourceItemId;
  if (sourceId) {
    const derived = links.find(link => link.sourcePageId === page.id
      && link.sourceBlockId === undefined && link.relation === "derived_from"
      && link.target.id === sourceId);
    const label = source?.sourceTitle ?? derived?.target.labelSnapshot;
    return {resource: {kind: derived?.target.kind ?? "source", resourceId: sourceId}, label: label || "来源"};
  }
  return {resource: {kind: "note", resourceId: page.id}, label: page.title || "未命名笔记"};
}
