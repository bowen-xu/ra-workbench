import {createHash} from 'node:crypto';
import sqlite3 from '@appthreat/sqlite3';

type Connection = Awaited<ReturnType<typeof sqlite3.open>>;
type Scalar = string | number | bigint | Buffer | null;
export interface BaselineAdapters {
  readonly text?: {
    fold(text: string): string;
    displayTitle(body: string, quote: string, fallback: string): string;
  };
  readonly sortKey?: (text: string) => Uint8Array;
  readonly blockProjection?: (blockType: string, props: string, content: string) => string;
}

const RUST_SPACE = '[\\u0009-\\u000d\\u0020\\u0085\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]';
const trimStart = new RegExp('^' + RUST_SPACE + '+', 'u');
const trimEnd = new RegExp(RUST_SPACE + '+$', 'u');
const splitSpace = new RegExp(RUST_SPACE + '+', 'u');

/** Unimplemented functions throw when called, so empty-schema coverage stays explicit. */
export function registerBaselineFunctions(database: Connection, adapters: BaselineAdapters = {}): {
  calls: Record<string, number>; unavailable: readonly string[];
} {
  const calls: Record<string, number> = {};
  const text = adapters.text;
  const unavailable = [
    ...(!adapters.sortKey ? ['ra_note_sort_key_v1'] : []),
    ...(!adapters.blockProjection ? ['ra_note_block_projection_v1'] : []),
    ...(!text ? ['ra_note_fold_v1', 'ra_note_display_title_v1', 'data_text_lowercase_v1'] : []),
  ];
  function register(name: string, operation: (...values: Scalar[]) => Scalar): void {
    const callback = (...values: unknown[]): Scalar => {
      calls[name] = (calls[name] ?? 0) + 1;
      return operation(...values.map(scalar));
    };
    Object.defineProperty(callback, 'length', {value: operation.length});
    database.function(name, {deterministic: true, innocuous: true, directOnly: false}, callback);
  }
  register('ra_writing_note_title_v1', value => {
    const name = expectText(value).split('/').at(-1) ?? '';
    return /\.ranote$/i.test(name) ? name.slice(0, -7) : name;
  });
  register('data_journal_operation_id', (conversation, batch) => journalOperationId(expectText(conversation), expectText(batch)));
  register('data_text_trim_v1', value => rustTrim(expectText(value)));
  register('data_text_collapse_whitespace_v1', value => rustTrim(expectText(value)).split(splitSpace).join(' '));
  register('data_text_lowercase_v1', value => {
    if (!text) throw new Error('MIGRATION_FUNCTION_UNAVAILABLE data_text_lowercase_v1');
    return text.fold(expectText(value));
  });
  register('data_json_quote_v1', value => JSON.stringify(expectText(value)));
  register('data_sha256_v1', value => createHash('sha256').update(expectText(value)).digest('hex'));
  register('data_text_char_count_v1', value => [...expectText(value)].length);
  register('data_text_prefix_v1', (value, count) => {
    if ((typeof count !== 'number' && typeof count !== 'bigint') || count < 0
      || (typeof count === 'number' && !Number.isSafeInteger(count))) throw new Error('DATA_VALUE_FUNCTION_INVALID nonnegative-integer');
    return [...expectText(value)].slice(0, Number(count)).join('');
  });
  register('data_text_trim_end_matches_v1', (value, suffix) => {
    const characters = new Set(expectText(suffix));
    const source = [...expectText(value)];
    while (source.length > 0 && characters.has(source.at(-1) ?? '')) source.pop();
    return source.join('');
  });
  register('ra_note_display_title_v1', (body, quote, fallback) => {
    if (!text) throw new Error('MIGRATION_FUNCTION_UNAVAILABLE ra_note_display_title_v1');
    return text.displayTitle(expectText(body), expectText(quote), expectText(fallback));
  });
  register('ra_note_fold_v1', value => {
    if (!text) throw new Error('MIGRATION_FUNCTION_UNAVAILABLE ra_note_fold_v1');
    return text.fold(expectText(value));
  });
  register('ra_note_sort_key_v1', value => {
    if (!adapters.sortKey) throw new Error('MIGRATION_FUNCTION_UNAVAILABLE ra_note_sort_key_v1');
    return Buffer.from(adapters.sortKey(expectText(value)));
  });
  register('ra_note_reverse_key_v1', value => {
    if (!Buffer.isBuffer(value)) throw new Error('DATA_VALUE_FUNCTION_INVALID blob');
    const reversed = Buffer.alloc(value.length * 2 + 1);
    for (let index = 0; index < value.length; index++) {
      reversed[index * 2] = 254;
      reversed[index * 2 + 1] = 255 - (value[index] ?? 0);
    }
    reversed[reversed.length - 1] = 255;
    return reversed;
  });
  register('ra_note_utc_millis_v1', value => utcMillis(expectText(value)));
  register('ra_note_block_projection_v1', (blockType, props, content) => {
    if (!adapters.blockProjection) throw new Error('MIGRATION_FUNCTION_UNAVAILABLE ra_note_block_projection_v1');
    return adapters.blockProjection(expectText(blockType), expectText(props), expectText(content));
  });
  return {calls, unavailable};
}

function scalar(value: unknown): Scalar {
  if (value === null || typeof value === 'string' || typeof value === 'number'
    || typeof value === 'bigint' || Buffer.isBuffer(value)) return value;
  throw new Error('DATA_VALUE_FUNCTION_INVALID scalar');
}

function expectText(value: Scalar | undefined): string {
  if (typeof value !== 'string') throw new Error('DATA_VALUE_FUNCTION_INVALID text');
  return value;
}

function rustTrim(value: string): string {return value.replace(trimStart, '').replace(trimEnd, '');}

export function journalOperationId(conversation: string, batch: string): string {
  const namespace = uuidBytes(conversation);
  const identity = uuidBytes(batch);
  const bytes = createHash('sha1').update(namespace).update(identity).digest().subarray(0, 16);
  bytes[6] = ((bytes[6] ?? 0) & 15) | 80;
  bytes[8] = ((bytes[8] ?? 0) & 63) | 128;
  const hex = bytes.toString('hex');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

function uuidBytes(text: string): Buffer {
  const value = text.startsWith('urn:uuid:') ? text.slice(9) : text.startsWith('{') && text.endsWith('}') ? text.slice(1, -1) : text;
  if (!/^(?:[0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.test(value)) {
    throw new Error('DATA_JOURNAL_IDENTITY_INVALID expected non-nil UUID text');
  }
  const bytes = Buffer.from(value.replaceAll('-', ''), 'hex');
  if (bytes.every(byte => byte === 0)) throw new Error('DATA_JOURNAL_IDENTITY_INVALID expected non-nil UUID text');
  return bytes;
}

/** Strict Gregorian RFC3339 parsing, with Euclidean millisecond flooring. */
export function utcMillis(text: string): number | null {
  const parts = /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?([Zz]|[+-]\d{2}:\d{2})$/.exec(text);
  if (!parts) return null;
  const year = Number(parts[1]);
  const month = Number(parts[2]);
  const day = Number(parts[3]);
  const hour = Number(parts[4]);
  const minute = Number(parts[5]);
  const second = Number(parts[6]);
  const fraction = Number(((parts[7] ?? '') + '000').slice(0, 3));
  const zone = parts[8] ?? '';
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const monthDays = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (month < 1 || month > 12 || day < 1 || day > (monthDays[month - 1] ?? 0)
    || hour > 23 || minute > 59 || second > 59) return null;
  let offset = 0;
  if (zone !== 'Z' && zone !== 'z') {
    const zoneHour = Number(zone.slice(1, 3));
    const zoneMinute = Number(zone.slice(4, 6));
    if (zoneHour > 23 || zoneMinute > 59) return null;
    offset = (zoneHour * 60 + zoneMinute) * (zone[0] === '-' ? -1 : 1);
  }
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(hour, minute, second, fraction);
  return date.getTime() - offset * 60_000;
}
