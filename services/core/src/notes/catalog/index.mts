import type {BindValue} from '@appthreat/sqlite3';
// Original catalog/mod.rs: metadata-only browse, persistent derived search and revision-scoped cursors.
import type {Connection} from '../../storage/connection.mts';
import type {AppStore} from '../../storage/app-store.mts';
import {StorageError} from '../../storage/error.mts';
import {NotesCommandError, NotesError} from '../error.mts';
import {readText, readOptionalText, readInteger, readBoolean, requiredRow, type SqlRow} from '../sql-values.mts';
import type {PageCatalogQuery, PageCatalogItem, PageCatalogPage, PageCatalogCursor} from './model.mts';
import {PageCatalogCursorSerde} from './model.mts';
import {CatalogSnapshot} from './snapshot.mts';
import {checkReady, utcMillis} from './order-keys.mts';
import {projectionRuntimeFor} from './text-projection.mts';
import * as sorted from './sorted.mts';
import * as search from './search.mts';
export type {PageCatalogQuery, PageCatalogPage} from './model.mts';
export {documentText, registerProjectionFunctions} from './text-projection.mts';
export function invalid(message: string): NotesError {return new NotesError('InvalidInput', message);}
export async function readRevision(connection: Connection): Promise<bigint> {
  return readInteger(await requiredRow(connection, 'select (select generation from note_page_catalog_state where id=1)+(select generation from note_catalog_search_state where id=1) as value', []), 'value');
}
export function rowItem(row: SqlRow, snippet: string): PageCatalogItem {
  const id = readText(row, 'id'), category = readText(row, 'category'), source = readOptionalText(row, 'source_id'), label = readText(row, 'source_label'), position = readInteger(row, 'favorite_position');
  return {id: `page:${id}`, title: readText(row, 'title'), snippet, category,
    owner: source !== null && category === 'dependent' ? {kind: 'highlight', id: source, label} : null,
    sourceLabel: label === '' ? null : label, updatedAt: readText(row, 'updated_at'), status: readText(row, 'status'), isFavorite: readBoolean(row, 'is_favorite'),
    favoritePosition: position === (1n << 63n) - 1n ? null : position,
    target: source === null ? {kind: 'page', pageId: id} : {kind: 'reading', pageId: id, noteId: source}};
}
export function querySql(favorites: boolean, category: boolean): string {
  const scope = category ? ' and category=?5' : '', select = 'select id,title,category,source_id,source_label,updated_at,status,is_favorite,favorite_position,catalog_updated_ms from note_page_catalog';
  return favorites ? `${select} where status=?1 and is_favorite=1 and (favorite_position,id)>(?2,?3)${scope} order by favorite_position,id limit ?4`
    : `${select} where status=?1 and catalog_updated_ms=?2 and id>?3${scope} union all ${select} where status=?1 and catalog_updated_ms<?2${scope} order by catalog_updated_ms desc,id limit ?4`;
}
/** Original same-package test entry; the production command supplies one durable preparation batch. */
export function queryFrom(connection: Connection, query: PageCatalogQuery): Promise<PageCatalogPage> {return queryWithPreparationBudget(connection, query, null);}
export async function queryWithPreparationBudget(connection: Connection, query: PageCatalogQuery, preparationBatches: bigint | null): Promise<PageCatalogPage> {
  try {return await queryWithPreparationBudgetInner(connection, query, preparationBatches);}
  catch (cause) {
    // Original rusqlite -> NotesError conversion, after the real transaction's cleanup.
    if (cause instanceof Error && 'code' in cause && typeof cause.code === 'string' && /^SQLITE_[A-Z_]+$/.test(cause.code)
      && 'errno' in cause && typeof cause.errno === 'number' && Number.isInteger(cause.errno)) throw NotesError.fromDatabase(cause);
    throw cause;
  }
}
async function queryWithPreparationBudgetInner(connection: Connection, query: PageCatalogQuery, preparationBatches: bigint | null): Promise<PageCatalogPage> {
  if (!['all', 'independent', 'dependent'].includes(query.category) || !['recent', 'favorites', 'archive', 'trash'].includes(query.view)
    || query.limit !== null && (query.limit < 1n || query.limit > 200n) || query.search !== null && Buffer.byteLength(query.search) > 4096) throw invalid('note_catalog_query_invalid：笔记列表查询范围无效。');
  if (query.sort !== null) sorted.ordering(query.sort);
  if (query.search !== null && search.terms(query.search, projectionRuntimeFor(connection).text).length !== 0) return search.querySearch(connection, query, preparationBatches);
  if (query.sort !== null) return sorted.queryFrom(connection, query);
  const tx = await CatalogSnapshot.begin(connection);
  try {
    await checkReady(connection, query, false, projectionRuntimeFor(connection).collation.collationVersion); const revision = await readRevision(connection);
    if (query.cursor !== null && Buffer.byteLength(query.cursor) > 8192) throw invalid('note_catalog_cursor_invalid：笔记列表游标无效。');
    let cursor: PageCatalogCursor | null = null;
    if (query.cursor !== null) {try {cursor = PageCatalogCursorSerde.decode(new TextEncoder().encode(query.cursor));} catch {throw invalid('note_catalog_cursor_invalid：笔记列表游标无效。');}}
    if (cursor !== null) {
      if (cursor.schema !== 1 || cursor.category !== query.category || cursor.view !== query.view) throw invalid('note_catalog_cursor_scope：笔记列表游标不属于当前查询。');
      if (cursor.revision !== revision) throw new NotesError('CatalogChanged', revision);
    }
    const status = query.view === 'archive' ? 'archived' : query.view === 'trash' ? 'trashed' : 'active', favorites = query.view === 'favorites', limit = query.limit ?? 20n;
    let after: bigint;
    if (favorites) after = cursor?.favoritePosition ?? -1n;
    else if (cursor === null) after = (1n << 63n) - 1n;
    else {const time = utcMillis(cursor.updatedAt); if (time === null) throw invalid('note_catalog_cursor_time_invalid：笔记列表游标时间无效。'); after = time;}
    const values: BindValue[] = [status, after, cursor?.id ?? '', limit + 1n]; if (query.category !== 'all') values.push(query.category);
    const rows = await connection.all(querySql(favorites, query.category !== 'all'), values) as SqlRow[], selected = rows.slice(0, Number(limit)), items = selected.map(row => rowItem(row, ''));
    let nextCursor: string | null = null;
    if (BigInt(rows.length) > limit) {
      const last = items.at(-1), position = selected.at(-1); if (last === undefined || position === undefined) throw invalid('note_catalog_empty_page');
      nextCursor = new TextDecoder().decode(PageCatalogCursorSerde.encode({schema: 1, revision, category: query.category, view: query.view,
        updatedAt: last.updatedAt, id: readText(position, 'id'), favoritePosition: readInteger(position, 'favorite_position')}));
    }
    await tx.commit(); return {items, revision, nextCursor};
  } finally {await tx[Symbol.asyncDispose]();}
}
export async function queryNotePageCatalog(store: AppStore, query: PageCatalogQuery): Promise<PageCatalogPage> {
  try {return await store.query(connection => queryWithPreparationBudget(connection, query, 1n));}
  catch (cause) {
    if (cause instanceof NotesError || cause instanceof StorageError) throw NotesCommandError.from(cause);
    if (cause instanceof Error) throw NotesCommandError.fromDatabase(cause); throw cause;
  }
}
