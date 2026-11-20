import type {MutationResult} from '../connection.mts';
import {record} from './worker-protocol.mts';
export function row<T>(value: unknown, array = false): T | undefined {
  if (value === undefined) return;
  const valid = (item: unknown) => item === null || typeof item === 'string' || typeof item === 'number' || typeof item === 'bigint' || item instanceof Uint8Array;
  if (!(array ? Array.isArray(value) && value.every(valid) : record(value) && !Array.isArray(value) && Object.values(value).every(valid))) throw new Error('SQLITE_WORKER_ROW_INVALID');
  // The caller's generic SQL row is decoded only at this physical boundary.
  return value as T;
}
export function rows<T>(value: unknown, array = false): T[] {
  if (!Array.isArray(value)) throw new Error('SQLITE_WORKER_ROWS_INVALID');
  return value.map(item => {const decoded = row<T>(item, array); if (decoded === undefined) throw new Error('SQLITE_WORKER_ROW_INVALID'); return decoded;});
}
export function mutation(value: unknown): MutationResult {
  if (!record(value) || (typeof value.lastID !== 'number' && typeof value.lastID !== 'bigint') || typeof value.changes !== 'number' || !Number.isSafeInteger(value.changes) || value.changes < 0) throw new Error('SQLITE_WORKER_MUTATION_INVALID');
  return {lastID: value.lastID, changes: value.changes};
}
