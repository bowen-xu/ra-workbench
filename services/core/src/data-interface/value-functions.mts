import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {createHash} from 'node:crypto';
import {createNoteTextProjection} from '@research-assistant/note-query';
import type {SqlFunctions} from '../storage/sql-functions.mts';

const RUST_SPACE = '[\\u0009-\\u000d\\u0020\\u0085\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]';
const start = new RegExp('^' + RUST_SPACE + '+', 'u');
const end = new RegExp(RUST_SPACE + '+$', 'u');
const split = new RegExp(RUST_SPACE + '+', 'u');
function text(value: unknown): string {
  if (typeof value !== 'string' || !value.isWellFormed()) throw new Error('DATA_VALUE_FUNCTION_INVALID: expected text');
  return value;
}

export function rustTrim(value: string): string {return value.replace(start, '').replace(end, '');}

/** Original versioned pure SQL functions, never capturing the database in a callback. */
export async function register(connection: SqlFunctions): Promise<void> {
  const projection = await createNoteTextProjection();
  const flags = {deterministic: true, innocuous: true, directOnly: false};
  connection.function('data_text_trim_v1', flags, (value: unknown) => rustTrim(text(value)));
  connection.function('data_text_collapse_whitespace_v1', flags, (value: unknown) => text(value).replace(start, '').replace(end, '').split(split).join(' '));
  connection.function('data_text_lowercase_v1', flags, (value: unknown) => projection.fold(text(value)));
  connection.function('data_json_quote_v1', flags, (value: unknown) => Buffer.from(encodeJsonValue(text(value))).toString('utf8'));
  connection.function('data_sha256_v1', flags, (value: unknown) => createHash('sha256').update(text(value)).digest('hex'));
  connection.function('data_text_char_count_v1', flags, (value: unknown) => [...text(value)].length);
  connection.function('data_text_prefix_v1', flags, (value: unknown, count: unknown) => {
    if ((typeof count !== 'number' && typeof count !== 'bigint') || count < 0 || (typeof count === 'number' && !Number.isSafeInteger(count))) {
      throw new Error('DATA_VALUE_FUNCTION_INVALID: expected nonnegative-integer');
    }
    const chars = [...text(value)]; return chars.slice(0, count > chars.length ? chars.length : Number(count)).join('');
  });
  connection.function('data_text_trim_end_matches_v1', flags, (value: unknown, matches: unknown) => {
    const chars = [...text(value)]; const endings = new Set(text(matches));
    while (chars.length && endings.has(chars.at(-1) ?? '')) chars.pop();
    return chars.join('');
  });
}
