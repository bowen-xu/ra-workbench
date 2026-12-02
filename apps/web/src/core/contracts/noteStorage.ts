import type { NotesGateway } from "@research-assistant/data/notes";

/** Existing whole-store transfer compatibility; uses the same Core store and file adapters. */
export type NoteTransferStorage = Pick<NotesGateway,
  "exportNotes" | "cancelNoteExport" | "listPages" | "listReadingNotes" |
  "getReadingNote" | "loadDocument" | "listOutgoing"
>;
