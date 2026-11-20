import type {BindValue} from '@appthreat/sqlite3';
// Original catalog/legacy_search.rs, c54f796: filter before LIMIT, hydrate only returned reading metadata.
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import type {Connection} from '../../storage/connection.mts';
import type {NoteSearchPage, NoteSearchQuery, NoteSearchResult} from '../model.mts';
import {validateStatus} from '../model.mts';
import {readingNoteMetadataFrom} from '../reading-note-repository.mts';
import {readText, type SqlRow} from '../sql-values.mts';
import {invalid} from './index.mts';
import {matchingPagesSql, terms as searchTerms} from './search.mts';
import {projectionRuntimeFor} from './text-projection.mts';
import {snapshot} from './metadata-projection.mts';
import {CatalogSnapshot} from './snapshot.mts';
const CursorSerde = defineSerde<readonly [string, string]>({kind: 'tuple', items: [{kind: 'string'}, {kind: 'string'}]});
export function sql(query: NoteSearchQuery, terms: readonly string[], values: BindValue[]): string {
  const kinds = query.objectKinds, includeReading = kinds === null || kinds.includes('reading_note'); let filter = 'c.status=?1';
  for (const [value, condition] of [[query.projectId, 'exists(select 1 from project_note_pages x where x.page_id=c.id and x.project_id=?)'],
    [query.tagId, 'exists(select 1 from note_page_tags x where x.page_id=c.id and x.tag_id=?)']] as const) {
    if (value !== null) {values.push(value); filter += ' and ' + condition.replaceAll('?', `?${values.length}`);}
  }
  if (query.isFavorite !== null) {values.push(query.isFavorite ? 1n : 0n); filter += ` and n.is_favorite=?${values.length}`;}
  let readingFilter = filter;
  for (const [value, column] of [[query.paperId, 's.paper_id_snapshot'], [query.noteType, 's.note_type'], [query.sourceState,
    "case when p.id is null then 'unavailable' when p.trashed_at is not null then 'paper_in_trash' when s.current_anchor_id is null then 'page_only' when a.content_sha256<>s.content_sha256 then 'needs_relocation' when s.note_type='page_note' then 'page_only' else 'exact' end"]] as const) {
    if (value !== null && includeReading) {values.push(value); readingFilter += ` and (${column})=?${values.length}`;}
  }
  // Preserve the original CROSS JOIN outer match loop for rare FTS hits.
  const ordinaryFrom = terms.length === 0 ? 'note_page_catalog c join note_pages n on n.id=c.id'
    : 'matches m cross join note_page_catalog c on c.id=m.page_id cross join note_pages n on n.id=c.id';
  const readingFrom = terms.length === 0 ? 'reading_note_sources s join note_page_catalog c on c.id=s.page_id join note_pages n on n.id=c.id'
    : 'matches m cross join reading_note_sources s on s.page_id=m.page_id cross join note_page_catalog c on c.id=s.page_id cross join note_pages n on n.id=c.id';
  const previewJoin = terms.length === 0 ? '' : ' left join note_catalog_blocks b on b.block_id=m.preview_block', snippet = terms.length === 0 ? 'c.title' : 'coalesce(substr(b.search_text,1,240),c.title)';
  const ordinary = `select c.id as object_id,'note_page' as object_kind,c.title,${snippet} as snippet,c.updated_at
        from ${ordinaryFrom}${previewJoin} where c.source_id is null and c.id>=?2 and (c.id>?2 or 'note_page'>?3) and ${filter}`;
  const reading = `select s.block_id as object_id,'reading_note' as object_kind,s.paper_title_snapshot as title,${snippet} as snippet,c.updated_at
        from ${readingFrom}
        left join bibliographic_items p on p.id=s.paper_id_snapshot left join attachments a on a.id=s.attachment_id_snapshot
        ${previewJoin} where s.block_id>=?2 and (s.block_id>?2 or 'reading_note'>?3) and ${readingFilter}`;
  const branches: string[] = []; if (kinds === null || kinds.includes('note_page')) branches.push(ordinary); if (includeReading) branches.push(reading);
  return `${terms.length === 0 ? '' : matchingPagesSql(terms)} ${branches.join(' union all ')} order by object_id,object_kind limit ?4`;
}
export async function searchFrom(connection: Connection, query: NoteSearchQuery): Promise<NoteSearchPage> {
  if (query.objectKinds?.some(kind => kind !== 'note_page' && kind !== 'reading_note')) throw invalid('搜索对象类型无效');
  const status = query.status ?? 'active'; if (!validateStatus(status)) throw invalid('搜索状态无效');
  const terms = searchTerms(query.search ?? '', projectionRuntimeFor(connection).text), requested = query.limit ?? 100n, limit = requested < 1n ? 1n : requested > 500n ? 500n : requested;
  let id = '', kind = '';
  if (query.cursor !== null && query.cursor !== '') {
    if (Buffer.byteLength(query.cursor) > 8192) throw invalid('搜索游标无效');
    try {[id, kind] = CursorSerde.decode(new TextEncoder().encode(query.cursor));} catch {throw invalid('搜索游标无效');}
  }
  if (query.objectKinds?.length === 0) return {items: [], nextCursor: null, indexState: 'ready'};
  const tx = terms.length === 0 ? await CatalogSnapshot.begin(connection) : await snapshot(connection, status);
  try {
    const values: BindValue[] = [status, id, kind, limit + 1n];
    for (const term of terms) values.push('"' + term.replaceAll('"', '""') + '"'); values.push(...terms);
    const statement = sql(query, terms, values), rows = await connection.all(statement, values) as SqlRow[], more = BigInt(rows.length) > limit;
    const items: NoteSearchResult[] = [];
    for (const row of rows.slice(0, Number(limit))) {
      const objectId = readText(row, 'object_id'), objectKind = readText(row, 'object_kind');
      items.push({objectId, objectKind, title: readText(row, 'title'), snippet: readText(row, 'snippet'), updatedAt: readText(row, 'updated_at'),
        source: objectKind === 'reading_note' ? (await readingNoteMetadataFrom(connection, objectId)).source : null});
    }
    let nextCursor: string | null = null;
    if (more) {const last = items.at(-1); if (last !== undefined) {try {nextCursor = new TextDecoder().decode(CursorSerde.encode([last.objectId, last.objectKind]));} catch {throw invalid('无法生成搜索游标');}}}
    await tx.commit(); return {items, nextCursor, indexState: 'ready'};
  } finally {await tx[Symbol.asyncDispose]();}
}
