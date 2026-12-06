import {registerNoteReferenceHolder} from "../../../core/features/notes/editor/noteReferenceHolder";

/** Core's own objects as holders of references, registered for as long as the
 * caller keeps the result. A plugin that tells its holders of a stored change
 * reaches them through these; a kind without a handler keeps its links. */
export function registerCoreReferenceHolders(): () => void {
  const release = [registerNoteReferenceHolder()];
  return () => { for (const end of release) end(); };
}
