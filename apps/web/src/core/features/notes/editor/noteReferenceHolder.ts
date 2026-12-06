import {NotesGatewayError} from "@research-assistant/data/notes";
import type {NotePageId} from "@research-assistant/core/notes";
import type {ReferenceChange, ReferenceLink} from "@research-assistant/workbench-sdk/domain-capabilities";
import {getNotesGateway} from "../gateways";
import {registerReferenceHolder, type ReferenceHolder, type ReferenceState} from "../../../runtime/plugins/referenceLinks";
import {requestNoteEmbedRefresh} from "../../../components/block-editor/noteEmbedRefresh";
import {noteEmbedPlacements} from "./noteEmbedLifecycle";

/** Notes are a holder of references: their embed blocks refer to content that
 * plugins keep. The handshake is answered from what a note saved, never from
 * an open editor's unsaved text, so that the answer is the same whoever asks. */
export const NOTE_REFERENCE_HOLDER = "note";

export async function confirmNoteReference(link: ReferenceLink, change: ReferenceChange): Promise<ReferenceState> {
  let snapshot: Awaited<ReturnType<ReturnType<typeof getNotesGateway>["loadDocument"]>>;
  try { snapshot = await getNotesGateway().loadDocument(link.holderId as NotePageId); }
  catch (reason) {
    // A page that is not there any more no longer carries anything.
    return reason instanceof NotesGatewayError && reason.code === "not_found" ? "gone" : "unavailable";
  }
  if (snapshot.page.status === "trashed") return "gone";
  const placements = noteEmbedPlacements(snapshot.document).get(change.kind) ?? [];
  return placements.some(placement => placement.blockId === link.placementId && placement.targetId === change.targetId)
    ? "alive" : "gone";
}

/** A block of the note is showing: it reads its content again. A note that is
 * not open keeps nothing of the content, so there is nothing to update. */
export function receiveNoteReference(link: ReferenceLink, change: ReferenceChange): Promise<void> {
  requestNoteEmbedRefresh({kind: change.kind, targetId: change.targetId, placementId: link.placementId});
  return Promise.resolve();
}

/** What a report calls a note: its title, as it was saved. Nothing for a note
 * that is not there to be read. */
export async function describeNoteReference(holderId: string): Promise<string | undefined> {
  try {
    const {page} = await getNotesGateway().loadDocument(holderId as NotePageId);
    return `笔记「${page.title}」`;
  } catch {
    return undefined;
  }
}

export const noteReferenceHolder: ReferenceHolder = Object.freeze({
  confirm: confirmNoteReference,
  receive: receiveNoteReference,
  describe: describeNoteReference,
});

/** Registers notes as a holder for as long as the caller keeps the result. */
export function registerNoteReferenceHolder(): () => void {
  return registerReferenceHolder(NOTE_REFERENCE_HOLDER, noteReferenceHolder);
}
