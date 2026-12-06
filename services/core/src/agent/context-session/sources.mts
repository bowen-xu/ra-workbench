// Original context_session/sources.rs: explicit resource reads, no filesystem grant or recursive expansion.
import {normalizeUuid} from '@research-assistant/workbench-backend-sdk/serde';
import type {Connection} from '../../storage/connection.mts';
import {Error} from './error.mts';
export * from './sources/contracts.mts';
import type {Selection} from './sources/contracts.mts';
import type {SearchAnswers} from './sources/search-questions.mts';
/** Core's own rows of the resource search, in the order it always kept: papers,
 * notes, files. A kind a package answered (plan 6.5, second slice) is not read
 * here; the notes are Core's. */
export async function search(db: Connection, query: string, answered: SearchAnswers = {}): Promise<Selection[]> {
  if (Buffer.byteLength(query) > 512) throw new Error('InvalidInput'); const found: Selection[] = [];
  try {
    if (answered.paper === undefined) {
      const papers = await db.all("select i.id,a.id as attachment_id,i.title,a.display_name from bibliographic_items i join attachments a on a.item_id=i.id where i.trashed_at is null and a.attachment_kind='pdf' and instr(lower(i.title||' '||a.display_name),lower(?1))>0 order by i.updated_at desc,a.id limit 60", [query]);
      for (const row of papers) found.push({resource: {kind: 'paper', resourceId: String(row.id), attachmentId: String(row.attachment_id), pageIndex: null}, label: `${row.title} · ${row.display_name}`});
    } else found.push(...answered.paper);
    const notes = await db.all("select id,title from note_pages where status='active' and instr(lower(title),lower(?1))>0 order by updated_at desc limit 60", [query]); for (const row of notes) found.push({resource: {kind: 'note', resourceId: normalizeUuid(String(row.id))}, label: `笔记 · ${row.title}`});
    if (answered.manuscriptFile === undefined) {
      const files = await db.all("select m.id,f.relative_path,m.title from manuscripts m join manuscript_files f on f.manuscript_id=m.id where m.status='active' and f.file_kind in ('tex','bib','style') and instr(lower(m.title||' '||f.relative_path),lower(?1))>0 order by m.updated_at desc,f.relative_path limit 60", [query]);
      for (const row of files) found.push({resource: {kind: 'manuscriptFile', resourceId: normalizeUuid(String(row.id)), path: String(row.relative_path)}, label: `${row.title} · ${row.relative_path}`});
    } else found.push(...answered.manuscriptFile);
    return found;
  } catch {throw new Error('Unavailable');}
}
export {materialize, materializeWithContext, MaterializationError} from './sources/materialization.mts';
