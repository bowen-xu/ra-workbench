import { useNotesClient, useNotesVersion } from "../features/notes/NotesClient";
import { noteResourceAccess, noteAnnotationAccess } from "../features/notes/noteResourceAccess";
import type { NoteResourceAccess, NoteAnnotationAccess } from "../contracts/noteResources";

export type { NoteResourceAccess, NoteResourceObservation, NoteResourceChange,
  NoteCatalogCommands, NoteDocumentCommands, NoteReadingCommands, NoteTransferCommands, NoteCommands,
  NoteAnnotationAccess, NoteAnnotationGateway, NoteHistoryCommand, NotePageSource } from "../contracts/noteResources";

export function useNoteResources(): NoteResourceAccess { return noteResourceAccess(useNotesClient()); }
export function useNoteAnnotations(): NoteAnnotationAccess { return noteAnnotationAccess(useNotesClient()); }
export function useNoteResourceVersion(): number {
  return useNotesVersion();
}

/** Shared document/list lifecycle transaction, receipts, and undo ownership. */
export {applyNotePageStatus, commitNoteMetadata, publishNoteMetadataReceipt} from "../features/notes/noteMetadataActions";
export {requestNotePageTrash} from "../features/notes/workspace/notePageTrash";
export {stageRecoveredNoteDocument} from "../features/notes/workspace/noteRecovery";
