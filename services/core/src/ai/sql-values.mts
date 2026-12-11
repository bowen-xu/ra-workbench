import type { BindValue } from '@appthreat/sqlite3';
import { isJsonObject } from '@research-assistant/workbench-backend-sdk/json-wire';
// Typed rusqlite row access for original AI repositories on the Node connection owner.
import { integer as sqlInteger } from '../storage/sql-values.mts';
import { decodeJsonValue, encodeCanonicalJsonValue, type JsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { Connection } from '../storage/connection.mts';
import { AiError } from './error.mts';

export type SqlRow = Record<string, unknown>;

export function text(row: SqlRow, key: string): string {
  const value = row[key];
  if (typeof value !== 'string') {
    throw AiError.fromDatabase(new TypeError(`Invalid column type for ${key}: expected TEXT`));
  }
  return value;
}

export function optionalText(row: SqlRow, key: string): string | null {
  return row[key] === null ? null : text(row, key);
}

export function integer(row: SqlRow, key: string): bigint {
  try {
    return sqlInteger(row[key]);
  } catch (cause) {
    throw AiError.fromDatabase(cause instanceof Error ? cause : new Error(String(cause)));
  }
}

export function optionalInteger(row: SqlRow, key: string): bigint | null {
  return row[key] === null ? null : integer(row, key);
}

export function boolean(row: SqlRow, key: string): boolean {
  return integer(row, key) !== 0n;
}

export async function requiredRow(db: Connection, sql: string, params: readonly BindValue[]): Promise<SqlRow> {
  const row = await db.get(sql, [...params]) as SqlRow | undefined;
  if (row === undefined) {
    throw AiError.fromDatabase(new Error('Query returned no rows'));
  }
  return row;
}

export function parseJson(value: string): JsonValue {
  return decodeJsonValue(new TextEncoder().encode(value));
}

export function stringifyJson(value: JsonValue): string {
  return new TextDecoder().decode(encodeCanonicalJsonValue(value));
}

export function field(value: JsonValue | undefined, key: string): JsonValue | undefined {
  return isJsonObject(value) ? value[key] : undefined;
}

export async function transaction<T>(db: Connection, operation: (tx: Connection) => Promise<T>): Promise<T> {
  await db.exec('BEGIN DEFERRED');
  try {
    const result = await operation(db);
    await db.exec('COMMIT');
    return result;
  } catch (cause) {
    try {
      await db.exec('ROLLBACK');
    } catch { /* Original Transaction Drop is best effort. */ }
    throw cause;
  }
}
