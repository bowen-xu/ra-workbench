import type {BindValue} from '@appthreat/sqlite3';
// Original catalog/search.rs, c54f796. Substring verification uses persisted projections, never bodies.
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import type {NoteTextProjection} from '@research-assistant/note-query';
import type {Connection} from '../../storage/connection.mts';
import {NotesError} from '../error.mts';
import {readText, readValue, requiredRow, type SqlRow} from '../sql-values.mts';
import type {PageCatalogQuery, PageCatalogSort, PageCatalogPage} from './model.mts';
import {PageCatalogSortSerde} from './model.mts';
import {invalid, readRevision, rowItem} from './index.mts';
import {snapshotWithBudget} from './metadata-projection.mts';
import {checkReady, utcMillis} from './order-keys.mts';
import {ordering, type Ordering} from './sorted.mts';
import {projectionRuntimeFor} from './text-projection.mts';
interface SearchCursor {readonly schema: number; readonly revision: bigint; readonly terms: readonly string[]; readonly view: string;
  readonly category: string; readonly id: string; readonly updatedAt: string; readonly sort: PageCatalogSort | null}
const SearchCursorSerde = defineSerde<SearchCursor>({kind: 'struct', denyUnknown: true, fields: {schema: {shape: {kind: 'u8'}}, revision: {shape: {kind: 'i64'}},
  terms: {shape: {kind: 'array', item: {kind: 'string'}}}, view: {shape: {kind: 'string'}}, category: {shape: {kind: 'string'}}, id: {shape: {kind: 'string'}},
  updatedAt: {shape: {kind: 'string'}}, sort: {shape: {kind: 'option', item: PageCatalogSortSerde.shape}, skipNone: true}}});
export function terms(text: string, runtime: NoteTextProjection): string[] {
  try {return runtime.queryTerms(text);} catch (cause) {throw invalid(cause instanceof Error ? cause.message : String(cause));}
}
function scanTerm(term: string): boolean {return [...term].length < 3 || term.includes('\0');}
/** Parameters 1..4 belong to the caller, FTS terms start at 5, followed by raw folded terms. */
export function matchingPagesSql(terms: readonly string[]): string {
  const hits: string[] = [];
  for (const [index, term] of terms.entries()) {
    const parameter = index + 5, raw = parameter + terms.length;
    if (scanTerm(term)) {
      hits.push(`select page_id,${index} as term,block_id from note_catalog_blocks where instr(folded_text,?${raw})>0`);
      hits.push(`select page_id,${index} as term,null as block_id from note_catalog_metadata_text where instr(folded_text,?${raw})>0`);
    } else {
      hits.push(`select b.page_id,${index} as term,b.block_id from note_catalog_block_search f join note_catalog_blocks b on b.rowid=f.rowid where note_catalog_block_search match ?${parameter} and instr(b.folded_text,?${raw})>0`);
      hits.push(`select m.page_id,${index} as term,null as block_id from note_catalog_metadata_search f join note_catalog_metadata_text m on m.rowid=f.rowid where note_catalog_metadata_search match ?${parameter} and instr(m.folded_text,?${raw})>0`);
    }
  }
  return `with hits as (${hits.join(' union all ')}), matches as (select page_id,min(block_id) as preview_block from hits group by page_id having count(distinct term)=${terms.length})`;
}
export function parameters(query: PageCatalogQuery, terms: readonly string[], cursor: SearchCursor | null, limit: bigint): BindValue[] {
  const values: BindValue[] = [query.view, cursor === null ? (1n << 63n) - 1n : utcMillis(cursor.updatedAt) ?? (1n << 63n) - 1n, cursor?.id ?? '', limit + 1n];
  for (const term of terms) values.push(scanTerm(term) ? term : '"' + term.replaceAll('"', '""') + '"');
  values.push(...terms); return values;
}
export function searchSql(terms: readonly string[], order: Ordering | null): string {
  const ordering = order ?? {column: 'catalog_updated_ms', index: 'time_down', descendingTime: true};
  return `${matchingPagesSql(terms)}
        select c.id,c.title,c.category,c.source_id,c.source_label,c.updated_at,c.status,c.is_favorite,c.favorite_position,coalesce(substr(b.search_text,1,240),'') as snippet
        from matches m join note_page_catalog c on c.id=m.page_id left join note_catalog_blocks b on b.block_id=m.preview_block
        where (case when ?1='trash' then c.status='trashed' else c.status<>'trashed' end)
        and (c.${ordering.column}${ordering.descendingTime ? '<' : '>'}?2 or (c.${ordering.column}=?2 and c.id>?3)) order by c.${ordering.column} ${ordering.descendingTime ? 'desc' : 'asc'},c.id limit ?4`;
}
export async function querySearch(connection: Connection, query: PageCatalogQuery, preparationBatches: bigint | null): Promise<PageCatalogPage> {
  const runtime = projectionRuntimeFor(connection), folded = terms(query.search ?? '', runtime.text);
  if (folded.length === 0) throw invalid('note_catalog_search_invalid：搜索词不能为空。');
  if (query.cursor !== null && Buffer.byteLength(query.cursor) > 8192) throw invalid('note_catalog_cursor_invalid：笔记搜索游标无效。');
  let cursor: SearchCursor | null = null;
  if (query.cursor !== null) {try {cursor = SearchCursorSerde.decode(new TextEncoder().encode(query.cursor));} catch {throw invalid('note_catalog_cursor_invalid：笔记搜索游标无效。');}}
  if (cursor !== null && (cursor.schema !== (query.sort === null ? 2 : 3) || cursor.terms.length !== folded.length || cursor.terms.some((term, index) => term !== folded[index])
    || cursor.view !== query.view || cursor.category !== query.category || (cursor.sort === null) !== (query.sort === null)
    || cursor.sort !== null && query.sort !== null && (cursor.sort.field !== query.sort.field || cursor.sort.direction !== query.sort.direction))) throw invalid('note_catalog_cursor_scope：笔记搜索游标不属于当前查询。');
  const tx = await snapshotWithBudget(connection, query.view === 'trash' ? 'trashed' : 'live', preparationBatches);
  try {
    await checkReady(connection, query, true, runtime.collation.collationVersion); const revision = await readRevision(connection);
    if (cursor !== null && cursor.revision !== revision) throw new NotesError('CatalogChanged', revision);
    const limit = query.limit ?? 20n, order = ordering(query.sort ?? {field: 'updatedAt', direction: 'descending'});
    let after: BindValue;
    if (cursor !== null) after = readValue(await requiredRow(connection, `select ${order.column} as value from note_page_catalog where id=?1`, [cursor.id]), 'value');
    else after = order.column === 'catalog_updated_ms' ? order.descendingTime ? (1n << 63n) - 1n : -(1n << 63n) : new Uint8Array();
    const bindings = parameters(query, folded, cursor, limit); bindings[1] = after;
    const rows = await connection.all(searchSql(folded, order), bindings) as SqlRow[], selected = rows.slice(0, Number(limit)), items = selected.map(row => rowItem(row, readText(row, 'snippet')));
    let nextCursor: string | null = null;
    if (BigInt(rows.length) > limit) {
      const last = items.at(-1); if (last === undefined) throw invalid('note_catalog_empty_page');
      try {nextCursor = new TextDecoder().decode(SearchCursorSerde.encode({schema: query.sort === null ? 2 : 3, sort: query.sort, revision, terms: folded,
        view: query.view, category: query.category, id: last.id.slice(5), updatedAt: last.updatedAt}));} catch {throw invalid('note_catalog_cursor_encode_failed');}
    }
    await tx.commit(); return {items, revision, nextCursor};
  } finally {await tx[Symbol.asyncDispose]();}
}
