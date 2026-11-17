// Original core/notes/literature_notes.rs, Workbench c54f796.
import type {Connection} from '../storage/connection.mts';
import type {NotePage} from './model.mts';
import {pageFrom} from './page-repository.mts';
import {readText, requiredRow, type SqlRow} from './sql-values.mts';
export interface LiteratureNoteSummary {readonly page: NotePage; readonly preview: string}
export async function listFrom(connection: Connection, paperId: string): Promise<LiteratureNoteSummary[]> {
  const rows = await connection.all(`select p.id from note_pages p where p.status = 'active'
         and not exists(select 1 from reading_note_sources s where s.page_id = p.id
             and (s.note_type = 'highlight' or (s.note_type = 'annotation' and trim(s.quote_exact) <> '')))
         and exists(select 1 from note_links l where l.source_page_id = p.id and l.source_block_id is null
             and l.target_kind = 'paper' and l.target_id = ?1 and l.relation_type = 'derived_from')
         order by p.created_at desc, p.position desc, p.id desc`, [paperId]) as SqlRow[];
  const result: LiteratureNoteSummary[] = [];
  for (const row of rows) {
    const id = readText(row, 'id'), preview = await requiredRow(connection, `select substr(coalesce(group_concat(plain_text, char(10)), ''), 1, 300) as preview from
             (select plain_text from note_blocks where page_id = ?1 and status = 'active'
              order by position, id limit 20)`, [id]);
    result.push({page: await pageFrom(connection, id), preview: readText(preview, 'preview')});
  }
  return result;
}
