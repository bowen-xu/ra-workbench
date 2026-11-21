import {test} from 'node:test';
import assert from 'node:assert/strict';
import {columnText, InvalidColumnType} from '../../src/storage/sql-values.mts';
import {openFixtureConnection} from '../original/agent/sqlite-fixture-owner.mts';

test('typed text reads retain actual INTEGER and REAL storage classes for equal Node numbers', async () => {
  const db = await openFixtureConnection();
  try {
    const row = await db.get('select 1 as int_value, 1.0 as real_value, typeof(1) as int_type, typeof(1.0) as real_type');
    assert.ok(row); assert.equal(row.int_value, 1); assert.equal(row.real_value, 1);
    for (const [value, storage, column, expected] of [[row.int_value, row.int_type, 0, 'Integer'], [row.real_value, row.real_type, 1, 'Real']] as const) {
      assert.throws(() => columnText(value, column, 'synthetic_column', storage), error => {
        assert.ok(error instanceof InvalidColumnType);
        assert.equal(error.column, column); assert.equal(error.columnName, 'synthetic_column');
        assert.equal(error.sqlType, expected); assert.equal(error.kind, 'InvalidColumnType');
        assert.equal(error.message, `Invalid column type ${expected} at index: ${column}, name: synthetic_column`); return true;
      });
    }
  } finally {await db.close();}
});

test('typed text reads preserve TEXT and classify BLOB and NULL without retaining column payloads', async () => {
  const db = await openFixtureConnection();
  try {
    const row = await db.get("select '中文 α.pdf' as text_value, x'ff' as blob_value, null as null_value, typeof(x'ff') as blob_type, typeof(null) as null_type");
    assert.ok(row); assert.equal(columnText(row.text_value, 0, 'text_value', 'text'), '中文 α.pdf');
    for (const [value, storage, expected] of [[row.blob_value, row.blob_type, 'Blob'], [row.null_value, row.null_type, 'Null']] as const) {
      assert.throws(() => columnText(value, 1, 'synthetic_column', storage), error => {
        assert.ok(error instanceof InvalidColumnType); assert.equal(error.sqlType, expected);
        assert.deepEqual(Object.keys(error).sort(), ['column', 'columnName', 'kind', 'name', 'sqlType']);
        assert.equal(error.cause, undefined); return true;
      });
    }
  } finally {await db.close();}
});
