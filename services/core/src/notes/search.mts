// Original core/notes/search.rs, Workbench c54f796.
import type {Connection} from '../storage/connection.mts';
import type {NoteSearchPage, NoteSearchQuery} from './model.mts';
import {NotesError} from './error.mts';
import {readingNoteFrom} from './reading-note-repository.mts';
import {deferredTransaction} from './transaction.mts';
import {readText, requiredRow, type SqlRow} from './sql-values.mts';
import {searchFrom} from './catalog/legacy-search.mts';
export interface InterruptHandle {interrupt(): void}
/** One shared manager owns the original cancellable index job across command calls. */
export class NoteIndexManager {
  private interrupt: InterruptHandle | null = null;
  begin(interrupt: InterruptHandle): void {if (this.interrupt !== null) throw new NotesError('IndexBusy'); this.interrupt = interrupt;}
  finish(): void {this.interrupt = null;}
  cancel(): boolean {if (this.interrupt === null) return false; this.interrupt.interrupt(); return true;}
}
export async function indexStateFrom(connection: Connection): Promise<string> {
  return readText(await requiredRow(connection, 'select state from note_index_state where id = 1', []), 'state');
}
export async function rebuildNoteIndexFrom(connection: Connection): Promise<void> {
  await connection.run("update note_index_state set state = 'rebuilding', last_error_code = null where id = 1", []);
  try {await deferredTransaction(connection, async transaction => {
    await transaction.run('delete from note_search', []);
    const rows = await transaction.all(`select p.id, p.title, p.updated_at,
                        coalesce((select group_concat(b.plain_text, char(10)) from note_blocks b where b.page_id = p.id), '') as body,
                        coalesce((select group_concat(t.name, ' ') from note_page_tags x join tags t on t.id = x.tag_id where x.page_id = p.id), '') as tags,
                        coalesce((select group_concat(r.title, ' ') from project_note_pages x join research_projects r on r.id = x.project_id where x.page_id = p.id), '') as projects
                 from note_pages p where not exists(select 1 from reading_note_sources s where s.page_id=p.id)`, []) as SqlRow[];
    for (const row of rows) await transaction.run(`insert into note_search
                     (object_id, object_kind, title, body, citation_text, paper_title, creators, tags, project_titles, source_state, updated_at)
                     values (?1, 'note_page', ?2, ?3, '', '', '', ?4, ?5, '', ?6)`,
    [readText(row, 'id'), readText(row, 'title'), readText(row, 'body'), readText(row, 'tags'), readText(row, 'projects'), readText(row, 'updated_at')]);
    const ids = (await transaction.all('select block_id from reading_note_sources order by block_id', []) as SqlRow[]).map(row => readText(row, 'block_id'));
    // The original collects every reading note before beginning inserts.
    const notes = [];
    for (const id of ids) notes.push(await readingNoteFrom(transaction, id));
    for (const note of notes) {
      const creators = readText(await requiredRow(transaction, `select coalesce(group_concat(case when c.literal_name <> '' then c.literal_name else trim(c.family_name || ' ' || c.given_name) end, ' '), '') as value
                 from item_creators x join creators c on c.id = x.creator_id where x.item_id = ?1`, [note.source.paperId]), 'value');
      const tags = readText(await requiredRow(transaction, `select coalesce(group_concat(t.name, ' '), '') as value
                 from reading_note_tags x join tags t on t.id = x.tag_id where x.block_id = ?1`, [note.id]), 'value');
      const projects = note.projectIds.length === 0 ? '' : readText(await requiredRow(transaction,
        `select coalesce(group_concat(title, ' '), '') as value from research_projects where id in (${note.projectIds.map(() => '?').join(',')})`, note.projectIds), 'value');
      await transaction.run(`insert into note_search
                 (object_id, object_kind, title, body, citation_text, paper_title, creators, tags, project_titles, source_state, updated_at)
                 values (?1, 'reading_note', ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)`,
      [note.id, note.source.paperTitle, note.body, note.source.quoteExact, note.source.paperTitle, creators, tags, projects, note.source.state, note.updatedAt]);
    }
    await transaction.run("update note_index_state set state = 'ready', last_rebuilt_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), last_error_code = null where id = 1", []);
  });} catch (cause) {
    const error = cause instanceof NotesError ? cause : NotesError.fromDatabase(cause instanceof Error ? cause : new Error(String(cause)));
    const database = error.kind === 'Database' ? error.cause : undefined;
    const cancelled = typeof database === 'object' && database !== null && 'errno' in database && typeof database.errno === 'number' && (database.errno & 255) === 9;
    try {await connection.run('update note_index_state set state = ?1, last_error_code = ?2 where id = 1', [cancelled ? 'dirty' : 'failed', cancelled ? 'cancelled' : 'rebuild_failed']);}
    catch { /* Original status repair is best-effort; retain the original rebuild failure. */ }
    if (cancelled) throw new NotesError('IndexCancelled'); throw error;
  }
}
export function searchNotesFrom(connection: Connection, query: NoteSearchQuery): Promise<NoteSearchPage> {return searchFrom(connection, query);}
