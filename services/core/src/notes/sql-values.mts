import type {BindValue} from '@appthreat/sqlite3';
import {isJsonObject} from '@research-assistant/workbench-backend-sdk/json-wire';
// Typed rusqlite row/Value access for the original Notes repositories on the Node driver.
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {decodeJsonValue, encodeCanonicalJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {toI64} from '@research-assistant/workbench-backend-sdk/integers';
import type {Connection} from '../storage/connection.mts';
import {NotesError} from './error.mts';
export type SqlRow = Record<string, unknown>;
/** Owned rusqlite Value: retain the actual SQLite storage class when rebinding a cursor. */
export function readValue(row: SqlRow, key: string): BindValue {
  const value = row[key];
  if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint' || value instanceof Uint8Array) return value;
  throw NotesError.fromDatabase(new TypeError(`Invalid column type for ${key}: expected SQLite value`));
}
export function readText(row: SqlRow, key: string): string {
  const value = row[key]; if (typeof value !== 'string') throw NotesError.fromDatabase(new TypeError(`Invalid column type for ${key}: expected TEXT`)); return value;
}
export function readOptionalText(row: SqlRow, key: string): string | null {return row[key] === null ? null : readText(row, key);}
export function readInteger(row: SqlRow, key: string): bigint {
  const value = row[key]; if (typeof value !== 'bigint' && typeof value !== 'number') throw NotesError.fromDatabase(new TypeError(`Invalid column type for ${key}: expected INTEGER`));
  try {return toI64(value);} catch (cause) {throw NotesError.fromDatabase(cause instanceof Error ? cause : new Error(String(cause)));}
}
export function readBoolean(row: SqlRow, key: string): boolean {return readInteger(row, key) !== 0n;}
export async function requiredRow(connection: Connection, sql: string, parameters: readonly BindValue[]): Promise<SqlRow> {
  const value = await connection.get(sql, [...parameters]); if (value === undefined) throw NotesError.fromDatabase(new Error('Query returned no rows')); return value as SqlRow;
}
export function jsonParse(raw: string): JsonValue {return decodeJsonValue(new TextEncoder().encode(raw));}
export function jsonString(value: JsonValue): string {return new TextDecoder().decode(encodeCanonicalJsonValue(value));}
export function jsonField(value: JsonValue | undefined, key: string): JsonValue | undefined {
  return isJsonObject(value) ? value[key] : undefined;
}
export function jsonText(value: JsonValue | undefined, key: string): string | undefined {const field = jsonField(value, key); return typeof field === 'string' ? field : undefined;}
export function orderedValues(value: JsonValue): JsonValue[] {
  if (!isJsonObject(value)) return [];
  return Object.keys(value).sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b))).map(key => value[key] ?? null);
}
/** Original serde_json::Value equality; map insertion order is not semantic. */
export function jsonValueEqual(left: JsonValue, right: JsonValue): boolean {
  if (left === right) return true;
  if (left === null || right === null || typeof left !== 'object' || typeof right !== 'object') return false;
  if (Array.isArray(left) || Array.isArray(right)) return Array.isArray(left) && Array.isArray(right) && left.length === right.length && left.every((item, index) => jsonValueEqual(item, right[index] ?? null));
  if (!isJsonObject(left) || !isJsonObject(right)) return false;
  const keys = Object.keys(left); return keys.length === Object.keys(right).length && keys.every(key => Object.hasOwn(right, key) && jsonValueEqual(left[key] ?? null, right[key] ?? null));
}
