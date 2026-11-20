import type {BindValue} from '@appthreat/sqlite3';
// Finite Node row/binding port for the original local rusqlite calls. No connection acquisition or transaction policy.
import type {Connection} from '../storage/connection.mts';
import {Error} from './index.mts';
export type Row = readonly unknown[];
export function text(row: Row, index: number): string {if (typeof row[index] !== 'string') throw Error.fromDatabase(new globalThis.Error(`InvalidColumnType(${index},Text)`)); return row[index];}
export function optionalText(row: Row, index: number): string | null {return row[index] === null ? null : text(row, index);}
export function integer(row: Row, index: number): bigint {const value = row[index]; if (typeof value === 'bigint') return value; if (typeof value === 'number' && Number.isSafeInteger(value)) return BigInt(value); throw Error.fromDatabase(new globalThis.Error(`InvalidColumnType(${index},Integer)`));}
export function optionalInteger(row: Row, index: number): bigint | null {return row[index] === null ? null : integer(row, index);}
export function boolean(row: Row, index: number): boolean {return integer(row, index) !== 0n;}
export async function query<T>(db: Connection, sql: string, args: readonly BindValue[], read: (row: Row) => T, first = false): Promise<T[]> {
  const mode = db.integerMode; db.configure('integerMode', 'bigint'); let stmt;
  try {stmt = await db.prepare(sql); await stmt.bind(args.map(value => typeof value === 'boolean' ? value ? 1 : 0 : value)); const result: T[] = []; for (;;) {const row = await stmt.get({rowMode: 'array'}); if (row === undefined) return result; if (!Array.isArray(row)) throw new TypeError('expected ordinal SQLite row'); result.push(read(row)); if (first) return result;}}
  catch (cause) {if (cause instanceof Error) throw cause; throw Error.fromDatabase(cause);}
  finally {try {if (stmt !== undefined) await stmt.finalize().catch(() => {});} finally {db.configure('integerMode', mode);}}
}
export async function optional<T>(db: Connection, sql: string, args: readonly BindValue[], read: (row: Row) => T): Promise<T | null> {return (await query(db, sql, args, read, true))[0] ?? null;}
export async function required<T>(db: Connection, sql: string, args: readonly BindValue[], read: (row: Row) => T): Promise<T> {const rows = await query(db, sql, args, read, true); if (rows.length === 0) throw Error.fromDatabase(new globalThis.Error('QueryReturnedNoRows')); return rows[0]!;}
export async function execute(db: Connection, sql: string, args: readonly BindValue[] = []): Promise<bigint> {try {return BigInt((await db.run(sql, args.map(value => typeof value === 'boolean' ? value ? 1 : 0 : value))).changes);} catch (cause) {throw Error.fromDatabase(cause);}}
/** serde_json::to_string_pretty formatting over bytes encoded by the unique shared JSON codec. */
export function prettyEncoded(raw: string): string {
  let result = '', quoted = false, escaped = false, depth = 0;
  for (let index = 0; index < raw.length; index++) {const char = raw[index]!;
    if (quoted) {result += char; if (escaped) escaped = false; else if (char === '\\') escaped = true; else if (char === '"') quoted = false; continue;}
    if (char === '"') {quoted = true; result += char;}
    else if (char === '{' || char === '[') {const close = char === '{' ? '}' : ']'; if (raw[index + 1] === close) {result += char + close; index++;} else {depth++; result += char + '\n' + '  '.repeat(depth);}}
    else if (char === '}' || char === ']') {depth--; result += '\n' + '  '.repeat(depth) + char;}
    else if (char === ',') result += ',\n' + '  '.repeat(depth);
    else if (char === ':') result += ': ';
    else result += char;
  }
  return result;
}
