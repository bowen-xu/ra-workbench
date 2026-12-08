/** Compatibility for existing imports and installed plugin facades. */
import type {NotePageId} from "@research-assistant/core/notes";
import {requestNotePageTrashEvent} from "../workspace/notePageTrash";

export const LITERATURE_NOTE_TRASH_EVENT = "research-assistant:trash-literature-note";
export {requestNotePageTrash} from "../workspace/notePageTrash";
export type {NotePageTrashRequest as LiteratureNoteTrashRequest} from "../workspace/notePageTrash";

export function requestLiteratureNoteTrash(pageId: NotePageId): Promise<void> {
  return requestNotePageTrashEvent(pageId, LITERATURE_NOTE_TRASH_EVENT);
}
