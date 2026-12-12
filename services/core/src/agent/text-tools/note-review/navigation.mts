// Sidebar navigation is an explicit user mutation only after rich review has settled.
import type { Connection } from '../../../storage/connection.mts';
import { PendingNoteSerde, StoredNoteSerde, type StoredNote } from '../note/storage.mts';
import { resolved, metadata } from './index.mts';
import * as hbs from '../../../notes/hbs.mts';
import { TEXT_SQL } from '../original-sql.mts';

const equal = (a: StoredNote | null, b: StoredNote) => a !== null && Buffer.from(StoredNoteSerde.encode(a)).equals(Buffer.from(StoredNoteSerde.encode(b)));

export async function activeReviews(db: Connection, page: string) {
  return (await db.all(TEXT_SQL['note_review/navigation.rs:active_reviews'][0], [page])).map(row => PendingNoteSerde.decode(Buffer.from(String(row.candidate_json))));
}

export async function checkNavigation(db: Connection, before: StoredNote) {
  for (const note of await activeReviews(db, before.pageId)) {
    if (!resolved(note) || !equal(note.saved, before)) {
      throw new Error('请先完成修改审阅或核对版本冲突，再移动页面链接。');
    }
  }
}

export async function synchronizeNavigation(tx: Connection, before: StoredNote, after: StoredNote) {
  await checkNavigation(tx, before);
  await hbs.synchronizeNavigationIfSettled(tx, before, after);
  const sql = TEXT_SQL['note_review/navigation.rs:synchronize_navigation'];
  const rows = await tx.all(sql[0], [before.pageId]);
  for (const row of rows) {
    if (typeof row.conversation_id !== 'string' || typeof row.proposal_id !== 'string') {
      throw new Error('invalid review identity');
    }
    const note = PendingNoteSerde.decode(Buffer.from(String(row.candidate_json)));
    note.candidate = structuredClone(after);
    note.saved = structuredClone(after);
    note.reviewDocument = structuredClone(after.document);
    note.reviewMetadata = metadata(after);
    note.manualEdited = true;
    await tx.run(sql[1], [
      row.conversation_id,
      before.pageId,
      row.proposal_id,
      new TextDecoder().decode(PendingNoteSerde.encode(note)),
    ]);
  }
}
