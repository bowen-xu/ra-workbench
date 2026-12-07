import type { NotePageId } from "@research-assistant/core/notes";

// Keep the existing event wire identity for already running hosts.
export const NOTE_PAGE_TRASH_EVENT = "research-assistant:trash-literature-note";
export interface NotePageTrashRequest {
  readonly pageId: NotePageId;
  readonly resolve: () => void;
  readonly reject: (reason: unknown) => void;
}

/** The app-owned editing host protects any open draft before moving a page to trash. */
export function requestNotePageTrash(pageId: NotePageId): Promise<void> {
  return new Promise((resolve, reject) => {
    const event = new CustomEvent<NotePageTrashRequest>(NOTE_PAGE_TRASH_EVENT, { cancelable: true, detail: { pageId, resolve, reject } });
    if (window.dispatchEvent(event)) reject(new Error("笔记编辑器尚未就绪，请重试删除。"));
  });
}
