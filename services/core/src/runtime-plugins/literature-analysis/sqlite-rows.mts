// Original ordinal and lazy typed-row decoding; no domain SQL or worker owner.
import type {Connection, SqlBindValue, TypedSqlRow} from '../../storage/connection.mts';
import {InvalidColumnType, FromSqlConversionFailure, type SqlStorageType} from '../../storage/sql-values.mts';
export type Row = TypedSqlRow;
export async function* query(db: Connection, sql: string, args: readonly SqlBindValue[]): AsyncGenerator<Row> {
  const statement = await db.prepare(sql);
  try {
    if (statement.getTyped === undefined) throw new Error('SQLITE_TYPED_ROW_UNAVAILABLE');
    await statement.bind([...args]);
    for (;;) {const row = await statement.getTyped(); if (row === undefined) return; yield row;}
  } finally {await statement.finalize();}
}
export async function optional(db: Connection, sql: string, args: readonly SqlBindValue[]): Promise<Row | null> {for await (const row of query(db, sql, args)) return row; return null;}
export async function required(db: Connection, sql: string, args: readonly SqlBindValue[]): Promise<Row> {
  const row = await optional(db, sql, args); if (row === null) throw Object.assign(new Error('Query returned no rows'), {code: 'SQLITE_NOTFOUND'}); return row;
}
function column(row: Row, index: number) {const result = row.columns[index]; if (result === undefined) throw new RangeError('SQLITE_COLUMN_INDEX_INVALID'); return result;}
export function text(row: Row, index: number): string {
  const observed = column(row, index), value = row.values[index];
  if (observed.type !== 'Text') throw new InvalidColumnType(index, observed.name, observed.type);
  if (!(value instanceof Uint8Array)) throw new TypeError('SQLITE_TYPED_TEXT_INVALID');
  try {return new TextDecoder('utf8', {fatal: true}).decode(value);}
  catch (cause) {throw new FromSqlConversionFailure(index, observed.type, cause);}
}
export function optionalText(row: Row, index: number): string | null {return column(row, index).type === 'Null' ? null : text(row, index);}
export function integer(row: Row, index: number): bigint {
  const observed = column(row, index), value = row.values[index];
  if (observed.type !== 'Integer') throw new InvalidColumnType(index, observed.name, observed.type);
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number' && Number.isSafeInteger(value)) return BigInt(value);
  throw new TypeError('SQLITE_INTEGER_PRECISION_LOSS');
}
export function optionalInteger(row: Row, index: number): bigint | null {return column(row, index).type === 'Null' ? null : integer(row, index);}
export function conversion(index: number, type: SqlStorageType, cause?: unknown): FromSqlConversionFailure {return new FromSqlConversionFailure(index, type, cause);}
