/** Original generation snapshots compare complete ordered rusqlite Value rows.
 * The Node comparison encoding keeps storage classes and exact owned values;
 * these strings are test-local snapshots, never persisted Debug output. */
import assert from 'node:assert/strict';
import type {Statement, TypedSqlRow} from '../../../../src/storage/connection.mts';

function snapshot(row: TypedSqlRow): string {
  assert.equal(row.values.length, row.columns.length);
  return JSON.stringify(row.columns.map((column, index) => {
    const value = row.values[index];
    switch (column.type) {
      case 'Null': assert.equal(value, null); return ['Null'];
      case 'Integer': assert.ok(typeof value === 'bigint'); return ['Integer', value.toString()];
      case 'Real': {
        assert.ok(typeof value === 'number');
        const bytes = Buffer.alloc(8); bytes.writeDoubleLE(value);
        return ['Real', bytes.toString('hex')];
      }
      case 'Text': {
        assert.ok(value instanceof Uint8Array);
        return ['Text', new TextDecoder('utf8', {fatal: true, ignoreBOM: true}).decode(value)];
      }
      case 'Blob': assert.ok(value instanceof Uint8Array); return ['Blob', Buffer.from(value).toString('hex')];
    }
  }));
}

export async function snapshotRows(statement: Statement, bindings: readonly unknown[]): Promise<string[]> {
  assert.ok(statement.getTyped, 'original snapshots require physical SQLite storage classes');
  await statement.bind([...bindings]);
  const rows: string[] = [];
  for (;;) {
    const row = await statement.getTyped();
    if (row === undefined) return rows;
    rows.push(snapshot(row));
  }
}
