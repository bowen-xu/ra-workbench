/** Compatibility for existing imports and installed plugin facades. */
import type {NotePageId} from "@research-assistant/core/notes";
import {requestNotePageTrashEvent} from "../workspace/notePageTrash";

export const LINKED_NOTE_TRASH_EVENT = "research-assistant:trash-linked-note";
export {requestNotePageTrash} from "../workspace/notePageTrash";
export type {NotePageTrashRequest as LinkedNoteTrashRequest} from "../workspace/notePageTrash";

export function requestLinkedNoteTrash(pageId: NotePageId): Promise<void> {
  return requestNotePageTrashEvent(pageId, LINKED_NOTE_TRASH_EVENT);
}
