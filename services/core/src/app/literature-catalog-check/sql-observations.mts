// Node binding of the original synthetic acceptance projections' SQLite ValueRef reads.
// The caller retains the physical connection guard; SQL and domain comparisons stay in each original entry.
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {Connection} from '../../storage/connection.mts';

export interface ObservationPolicy {
  readonly real: 'bits' | 'taggedBits' | 'number' | 'reject';
  readonly blob: 'hex' | 'reject';
  readonly unexpected: string;
  readonly first?: boolean;
  readonly arguments?: readonly (string | number | bigint | Buffer | null)[];
}
export async function readObservationRows(db: Connection, sql: string, policy: ObservationPolicy): Promise<Record<string, JsonValue>[]> {
  const statement = await db.prepare(sql), mode = db.integerMode;
  try {
    db.configure('integerMode', 'bigint');
    await statement.bind([...(policy.arguments ?? [])]);
    const columns = statement.columns;
    if (columns === undefined) throw new Error('synthetic SQL projection has no column metadata');
    const output: Record<string, JsonValue>[] = [];
    for (;;) {
      const row = await statement.get({rowMode: 'array'});
      if (row === undefined) return output;
      if (!Array.isArray(row) || row.length !== columns.length) throw new Error('synthetic SQL projection column count changed');
      const fields: Record<string, JsonValue> = {};
      for (const [index, column] of columns.entries()) fields[column.name] = observation(row[index], policy);
      output.push(fields);
      if (policy.first) return output;
    }
  } finally {
    try {await statement.finalize();} finally {db.configure('integerMode', mode);}
  }
}
function observation(value: unknown, policy: ObservationPolicy): JsonValue {
  if (value === null || typeof value === 'bigint') return value;
  if (typeof value === 'string' && value.isWellFormed()) return value;
  if (typeof value === 'number') {
    if (policy.real === 'reject') throw new Error(policy.unexpected);
    if (policy.real === 'number') {
      if (!Number.isFinite(value)) throw new Error('nonfinite synthetic SQL value');
      return value;
    }
    const bytes = Buffer.alloc(8); bytes.writeDoubleBE(value); const bits = bytes.toString('hex');
    return policy.real === 'bits' ? bits : {f64Bits: bits};
  }
  if (Buffer.isBuffer(value) && policy.blob === 'hex') return {blobHex: value.toString('hex')};
  throw new Error(policy.unexpected);
}
