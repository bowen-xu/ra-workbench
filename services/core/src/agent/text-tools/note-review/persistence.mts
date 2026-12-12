// Formal S and review B commit independently. Original snapshots remain whole-operation Undo evidence.
import type { Connection } from '../../../storage/connection.mts';
import { apply, type PageChange } from '../../../notes/text-change-set.mts';
import * as hbs from '../../../notes/hbs.mts';
import { StoredNoteSerde, PendingNoteSerde, load, type PendingNote, type StoredNote } from '../note/storage.mts';
import { baselineDocument, baselineMetadata, metadata, metadataEqual, id } from './index.mts';
import * as chunks from './chunks.mts';
import { TEXT_SQL } from '../original-sql.mts';

export async function checkpoint(tx: Connection, group: PendingNote[]) {
  for (const note of group) {
    note.reviewDocument = baselineDocument(note);
    note.reviewMetadata = baselineMetadata(note);
  }
  const changes: PageChange[] = [];
  for (const note of group) {
    const before = note.saved ?? note.baseline;
    const after = note.candidate;
    const changed = before !== null && after !== null ? !metadataEqual(before, after) || !chunks.equal(before.document, after.document) : before !== null ? before.status !== 'trashed' : after !== null;
    if (changed) {
      changes.push({ before: structuredClone(before), after: structuredClone(after) });
    }
  }
  const pages = await apply(tx, changes);
  for (const note of group) {
    const saved = await load(tx, id(note));
    if (note.candidate !== null)
      note.candidate = structuredClone(saved);
    note.saved = saved;
    note.reviewMetadata = metadata(note.candidate);
    note.reviewedMetadata = true;
    await hbs.synchronizeBaselineIfInitialized(tx, id(note), baselineDocument(note));
  }
  return pages;
}

export async function matches(db: Connection, note: PendingNote) {
  const saved = note.saved ?? note.baseline;
  if (saved === null)
    return true;
  try {
    return Buffer.from(StoredNoteSerde.encode(await load(db, saved.pageId))).equals(Buffer.from(StoredNoteSerde.encode(saved)));
  } catch {
    return false;
  }
}

export async function synchronizeMetadata(tx: Connection, before: StoredNote, after: StoredNote) {
  const sql = TEXT_SQL['note_review/persistence.rs:synchronize_metadata'];
  const rows = await tx.all(sql[0], [before.pageId]);
  for (const row of rows) {
    if (typeof row.conversation_id !== 'string' || typeof row.proposal_id !== 'string') {
      throw new Error('invalid review identity');
    }
    const note = PendingNoteSerde.decode(Buffer.from(String(row.candidate_json)));
    if (note.saved === null || !Buffer.from(StoredNoteSerde.encode(note.saved)).equals(Buffer.from(StoredNoteSerde.encode(before)))) {
      continue;
    }
    const baseline = baselineMetadata(note), candidate = note.candidate;
    if (candidate !== null) {
      if (before.title !== after.title) {
        note.candidate = { ...note.candidate!, title: after.title };
        baseline.title = after.title;
        note.manualEdited = true;
      }
      if (before.parentId !== after.parentId) {
        note.candidate = { ...note.candidate!, parentId: after.parentId };
        baseline.parentId = after.parentId;
        note.manualEdited = true;
      }
      if (before.position !== after.position) {
        note.candidate = { ...note.candidate!, position: after.position };
        baseline.position = after.position;
        note.manualEdited = true;
      }
      if (before.status !== after.status) {
        note.candidate = { ...note.candidate!, status: after.status };
        baseline.status = after.status;
        note.manualEdited = true;
      }
      note.candidate = { ...note.candidate!, revision: after.revision };
    }
    note.reviewMetadata = baseline;
    note.saved = structuredClone(after);
    await tx.run(sql[1], [
      row.conversation_id,
      before.pageId,
      row.proposal_id,
      new TextDecoder().decode(PendingNoteSerde.encode(note)),
    ]);
  }
}
