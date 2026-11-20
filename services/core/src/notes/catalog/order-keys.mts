// Original order_keys.rs, c54f796. Pure keys; versions and malformed timestamps remain explicit.
import type {NoteCollation} from '@research-assistant/note-query';
import {noteReverseKey} from '@research-assistant/note-query';
import type {Connection} from '../../storage/connection.mts';
import type {SqlFunctions} from '../../storage/sql-functions.mts';
import {NotesError} from '../error.mts';
import {readText, requiredRow, type SqlRow} from '../sql-values.mts';
import type {PageCatalogQuery} from './model.mts';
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
