import type {BindValue} from '@appthreat/sqlite3';
// Original sorted.rs, c54f796: whitelist SQL columns/indexes, keyset seek and exact sort-scoped cursor.
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import type {Connection} from '../../storage/connection.mts';
import {NotesError} from '../error.mts';
import {readText, readValue, type SqlRow} from '../sql-values.mts';
import type {PageCatalogSort, PageCatalogQuery, PageCatalogPage} from './model.mts';
import {PageCatalogSortSerde} from './model.mts';
import {invalid, readRevision, rowItem} from './index.mts';
import {checkReady} from './order-keys.mts';
import {CatalogSnapshot} from './snapshot.mts';
import {projectionRuntimeFor} from './text-projection.mts';
export interface Ordering {readonly column: string; readonly index: string; readonly descendingTime: boolean}
export function ordering(sort: PageCatalogSort): Ordering {
  let down: boolean; if (sort.direction === 'ascending') down = false; else if (sort.direction === 'descending') down = true;
  else throw invalid('note_catalog_sort_invalid：笔记排序方向无效。');
  let column: string, index: string;
  switch (sort.field) {
    case 'title': column = down ? 'catalog_title_down' : 'catalog_title_key'; index = down ? 'title_down' : 'title_up'; break;
    case 'category': column = down ? 'catalog_category_down' : 'catalog_category_key'; index = down ? 'category_down' : 'category_up'; break;
    case 'source': column = down ? 'catalog_source_down' : 'catalog_source_key'; index = down ? 'source_down' : 'source_up'; break;
    case 'updatedAt': column = 'catalog_updated_ms'; index = down ? 'time_down' : 'time_up'; break;
    default: throw invalid('note_catalog_sort_invalid：笔记排序字段无效。');
  }
  return {column, index, descendingTime: sort.field === 'updatedAt' && down};
}
interface Cursor {readonly schema: number; readonly revision: bigint; readonly category: string; readonly view: string; readonly sort: PageCatalogSort; readonly id: string}
const CursorSerde = defineSerde<Cursor>({kind: 'struct', denyUnknown: true, fields: {schema: {shape: {kind: 'u8'}}, revision: {shape: {kind: 'i64'}},
  category: {shape: {kind: 'string'}}, view: {shape: {kind: 'string'}}, sort: {shape: PageCatalogSortSerde.shape}, id: {shape: {kind: 'string'}}}});
export function querySql(order: Ordering, query: PageCatalogQuery, after: boolean): string {
  const favorite = query.view === 'favorites', suffix = favorite ? 'favorite' : query.category === 'all' ? 'all' : 'category';
  const index = order.index === 'time_down' && !favorite ? suffix === 'all' ? 'note_catalog_recent_utc' : 'note_catalog_category_recent_utc' : `note_catalog_${order.index}_${suffix}`;
  const scope = `status=?1${query.category === 'all' ? '' : ' and category=?2'}${favorite ? ' and is_favorite=1' : ''}`;
  const select = `select id,title,category,source_id,source_label,updated_at,status,is_favorite,favorite_position,${order.column} from note_page_catalog indexed by ${index}`;
  if (order.descendingTime && after) return `${select} where ${scope} and ${order.column}=?4 and id>?5 union all ${select} where ${scope} and ${order.column}<?4 order by ${order.column} desc,id limit ?6`;
  return `${select} where ${scope}${after ? ` and (${order.column},id)>(?4,?5)` : ''} order by ${order.column} ${order.descendingTime ? 'desc' : 'asc'},id limit ?6`;
}
export async function queryFrom(connection: Connection, query: PageCatalogQuery): Promise<PageCatalogPage> {
  const sort = query.sort; if (sort === null) throw invalid('note_catalog_sort_required'); const order = ordering(sort), tx = await CatalogSnapshot.begin(connection);
  try {
    await checkReady(connection, query, false, projectionRuntimeFor(connection).collation.collationVersion); const revision = await readRevision(connection);
    if (query.cursor !== null && Buffer.byteLength(query.cursor) > 8192) throw invalid('note_catalog_cursor_invalid：笔记列表游标无效。');
    let cursor: Cursor | null = null;
    if (query.cursor !== null) {try {cursor = CursorSerde.decode(new TextEncoder().encode(query.cursor));} catch {throw invalid('note_catalog_cursor_invalid：笔记列表游标无效。');}}
    if (cursor !== null) {
      if (cursor.schema !== 3 || cursor.category !== query.category || cursor.view !== query.view || cursor.sort.field !== sort.field || cursor.sort.direction !== sort.direction) throw invalid('note_catalog_cursor_scope：笔记列表游标不属于当前排序。');
      if (cursor.revision !== revision) throw new NotesError('CatalogChanged', revision);
    }
    let after: BindValue = null;
    if (cursor !== null) {const row = await connection.get(`select ${order.column} as value from note_page_catalog where id=?1`, [cursor.id]) as SqlRow | undefined;
      if (row === undefined) throw invalid('note_catalog_cursor_missing：排序游标对象不存在。'); after = readValue(row, 'value');}
    const limit = query.limit ?? 20n, rows = await connection.all(querySql(order, query, cursor !== null),
      [query.view === 'archive' ? 'archived' : query.view === 'trash' ? 'trashed' : 'active', query.category, null, after, cursor?.id ?? '', limit + 1n]) as SqlRow[];
    const selected = rows.slice(0, Number(limit)), items = selected.map(row => rowItem(row, '')); let nextCursor: string | null = null;
    if (BigInt(rows.length) > limit) {
      const last = selected.at(-1); if (last === undefined) throw invalid('note_catalog_empty_page');
      nextCursor = new TextDecoder().decode(CursorSerde.encode({schema: 3, revision, category: query.category, view: query.view, sort, id: readText(last, 'id')}));
    }
    await tx.commit(); return {items, revision, nextCursor};
  } finally {await tx[Symbol.asyncDispose]();}
}
