import type {Statement, SqlBindValue} from './connection.mts';
import {NativeSqliteError} from './native-sqlite/types.mts';
function binding(value: unknown): SqlBindValue {
  if (value === undefined || value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint' || typeof value === 'boolean' || value instanceof Uint8Array || value instanceof ArrayBuffer || value instanceof DataView || value instanceof Date || value instanceof RegExp) return value;
  throw new NativeSqliteError(20, 'invalid_bind_value');
}

/** Keep duplicate column names and SQLite classes until the original decoder. */
export async function firstArray(statement: Statement, values: readonly unknown[]): Promise<unknown[] | undefined> {
  if (statement.getSync !== undefined) return statement.getSync(values.map(binding), {rowMode: 'array'});
  await statement.bind(values);
  return nextArray(statement);
}
async function nextArray(statement: Statement): Promise<unknown[] | undefined> {
  const row = await statement.get({rowMode: 'array'});
  if (row === undefined) return;
  if (!Array.isArray(row)) throw new NativeSqliteError(20, 'invalid_column_type');
  return row;
}
export async function allArrays(statement: Statement, values: readonly unknown[]): Promise<unknown[][]> {
  const bound = values.map(binding);
  if (statement.allSync !== undefined) return statement.allSync(bound, {rowMode: 'array'});
  if (statement.allArrays !== undefined) {
    const rawRows = await statement.allArrays(bound);
    for (const row of rawRows) {
      if (!Array.isArray(row)) throw new NativeSqliteError(20, 'invalid_column_type');
    }
    return rawRows;
  }
  await statement.bind(bound);
  const rows: unknown[][] = [];
  for (;;) {const row = await nextArray(statement); if (row === undefined) return rows; rows.push(row);}
}
