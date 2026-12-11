// Original order_keys.rs, c54f796. Pure keys; versions and malformed timestamps remain explicit.
import type {NoteCollation} from '@research-assistant/note-query';
import {noteReverseKey} from '@research-assistant/note-query';
import type {Connection} from '../../storage/connection.mts';
import type {SqlFunctions} from '../../storage/sql-functions.mts';
import {NotesError} from '../error.mts';
import {readText, requiredRow, type SqlRow} from '../sql-values.mts';
import type {PageCatalogQuery} from './model.mts';
import {projectionRuntimeFor} from './text-projection.mts';
export const TIME_VERSION = 'rfc3339-utc-ms-floor-v1';
/** Node adapter for time::Rfc3339. Validate calendar fields before Date can normalize them. */
export function utcMillis(text: string): bigint | null {
  if (Buffer.from(text).subarray(17, 19).equals(Buffer.from('60'))) return null;
  const parts = /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?([Zz]|([+-])(\d{2}):(\d{2}))$/u.exec(text);
  if (parts === null) return null;
  const year = Number(parts[1]), month = Number(parts[2]), day = Number(parts[3]), hour = Number(parts[4]), minute = Number(parts[5]), second = Number(parts[6]);
  const offsetHour = Number(parts[10] ?? 0), offsetMinute = Number(parts[11] ?? 0), leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (month < 1 || month > 12 || day < 1 || day > (days[month - 1] ?? 0) || hour > 23 || minute > 59 || second > 59 || offsetHour > 23 || offsetMinute > 59) return null;
  const millis = Number((parts[7] ?? '').slice(0, 3).padEnd(3, '0'));
  const value = new Date(0); value.setUTCFullYear(year, month - 1, day); value.setUTCHours(hour, minute, second, millis);
  const offset = (offsetHour * 60 + offsetMinute) * 60_000 * (parts[9] === '-' ? -1 : 1), result = value.getTime() - offset;
  return Number.isFinite(result) ? BigInt(result) : null;
}
export function register(connection: SqlFunctions, collation: NoteCollation): void {
  const flags = {deterministic: true, innocuous: true, directOnly: false};
  connection.function('ra_note_sort_key_v1', flags, (value: unknown) => {if (typeof value !== 'string') throw new TypeError('SQL_TEXT_REQUIRED'); return collation.sortKey(value);});
  connection.function('ra_note_reverse_key_v1', flags, (value: unknown) => {if (!(value instanceof Uint8Array)) throw new TypeError('SQL_BLOB_REQUIRED'); return noteReverseKey(value);});
  connection.function('ra_note_utc_millis_v1', flags, (value: unknown) => {if (typeof value !== 'string') throw new TypeError('SQL_TEXT_REQUIRED'); return utcMillis(value);});
}
export async function checkReady(connection: Connection, query: PageCatalogQuery, searching: boolean, collationVersion: string): Promise<void> {
  const row = await requiredRow(connection, 'select collation_version,time_version from note_catalog_order_state where id=1', []);
  if (readText(row, 'collation_version') !== collationVersion || readText(row, 'time_version') !== TIME_VERSION) throw new NotesError('IndexFailed', 'note_catalog_order_version：笔记排序投影版本不匹配，请重建派生目录。');
  const status = query.view === 'archive' ? 'archived' : query.view === 'trash' ? 'trashed' : 'active';
  const scope = searching ? "case when ?1='trash' then status='trashed' else status<>'trashed' end" : "status=?1 and (?2='all' or category=?2) and (?3=0 or is_favorite=1)";
  const values = searching ? [query.view] : [status, query.category, query.view === 'favorites' ? 1 : 0];
  const invalid = await connection.get(`select id,updated_at from note_page_catalog where catalog_updated_ms is null and (${scope}) limit 1`, values) as SqlRow | undefined;
  if (invalid !== undefined) {
    const id = readText(invalid, 'id'), text = readText(invalid, 'updated_at'), cause = utcMillis(text) === null && Buffer.from(text).subarray(17, 19).equals(Buffer.from('60'))
      ? '时间包含不可表示的闰秒' : '无法解析 RFC3339 时间';
    throw new NotesError('IndexFailed', `note_catalog_timestamp_invalid：笔记编辑时间无效（pageId=${id}）；${cause}。原始数据已保留。`);
  }
}

async function hasTable(connection: Connection, name: string): Promise<boolean> {
  const row = await connection.get("select 1 as present from sqlite_master where type='table' and name=?1", name);
  return row !== undefined;
}

async function tableColumns(connection: Connection, tableName: string): Promise<ReadonlySet<string>> {
  const rows = await connection.all('select name from pragma_table_info(?1)', tableName);
  return new Set(rows.map(row => String(row.name)));
}

/**
 * Atomically rebuilds derived note catalog sort keys whenever the database's
 * recorded `collation_version` differs from the active runtime's collation
 * producer (for example when cutting over from DuckDB-WASM to system ICU, or
 * after an OS ICU version upgrade). Discovers plugin-owned derived catalog
 * tables strictly by column signature so Core stays plugin-neutral.
 */
export async function reconcileNoteCatalogOrderState(connection: Connection): Promise<boolean> {
  if (!await hasTable(connection, 'note_catalog_order_state')) return false;
  let collationVersion: string;
  try {collationVersion = projectionRuntimeFor(connection).collation.collationVersion;} catch (cause) {
    if (cause instanceof Error && cause.message === 'note_catalog_projection_runtime_missing') return false;
    throw cause;
  }
  const current = await connection.get('select collation_version from note_catalog_order_state where id=1');
  if (current !== undefined && current.collation_version === collationVersion) return false;
  const hasPageCatalog = await hasTable(connection, 'note_page_catalog');
  const tables = await connection.all("select name from sqlite_master where type='table' and name not like 'sqlite_%'");
  const titleOrderTables: string[] = [];
  const foldedBodyTables: string[] = [];
  for (const row of tables) {
    const name = String(row.name);
    if (name === 'note_page_catalog' || !/^[a-z][a-z0-9_]*$/u.test(name)) continue;
    const cols = await tableColumns(connection, name);
    if (cols.has('title') && cols.has('source_label') && cols.has('title_key') && cols.has('title_down')
      && cols.has('source_key') && cols.has('source_down') && cols.has('metadata_text')) {
      titleOrderTables.push(name);
    } else if (cols.has('folded_text') && cols.has('search_text')) {
      foldedBodyTables.push(name);
    }
  }
  await connection.transaction(async transaction => {
    if (hasPageCatalog) {
      await transaction.exec(`update note_page_catalog set
        (catalog_title_key,catalog_title_down,catalog_category_key,catalog_category_down,
         catalog_source_key,catalog_source_down) = (
           with keys as materialized (
             select ra_note_sort_key_v1(note_page_catalog.title) as title_key,
               ra_note_sort_key_v1(case note_page_catalog.category when 'independent' then '独立笔记' else '附属笔记' end) as category_key,
               ra_note_sort_key_v1(note_page_catalog.source_label) as source_key
           ) select title_key,ra_note_reverse_key_v1(title_key),category_key,ra_note_reverse_key_v1(category_key),
             source_key,ra_note_reverse_key_v1(source_key) from keys
        )`);
    }
    for (const tableName of titleOrderTables) {
      await transaction.exec(`update "${tableName}" set
        title_key=ra_note_sort_key_v1(title), title_down=ra_note_reverse_key_v1(ra_note_sort_key_v1(title)),
        source_key=ra_note_sort_key_v1(source_label), source_down=ra_note_reverse_key_v1(ra_note_sort_key_v1(source_label)),
        metadata_text=ra_note_fold_v1(title || ' ' || source_label)`);
    }
    for (const tableName of foldedBodyTables) {
      await transaction.exec(`update "${tableName}" set folded_text=ra_note_fold_v1(search_text)`);
    }
    if (current === undefined) {
      await transaction.run('insert into note_catalog_order_state (id, collation_version, time_version) values (1, ?1, ?2)', [collationVersion, TIME_VERSION]);
    } else {
      await transaction.run('update note_catalog_order_state set collation_version=?1 where id=1', [collationVersion]);
    }
  });
  return true;
}
