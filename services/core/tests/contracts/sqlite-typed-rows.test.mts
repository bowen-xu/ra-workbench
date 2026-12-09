import {typedRow} from '../../src/storage/native-sqlite/worker-values.mts';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {openFixtureConnection} from '../original/agent/sqlite-fixture-owner.mts';
import {WorkerConnection} from '../../src/storage/native-sqlite/worker-connection.mts';
import {sqliteLibraryResource} from '../../src/app/sqlite-library-resource.mts';

test('physical typed rows keep duplicate names, raw text and exact integers across steps and reset', async () => {
  const db = await openFixtureConnection(); db.configure('integerMode', 'number');
  const statement = await db.prepare("select 9007199254740993 as duplicate, 1.0 as duplicate, cast(x'ff' as text) as invalid_text union all select 2, null, '中文'");
  try {
    assert.ok(statement.getTyped); await statement.bind([]);
    const first = await statement.getTyped(); assert.ok(first);
    assert.deepEqual(first.columns.map(c => [c.name, c.type]), [['duplicate','Integer'],['duplicate','Real'],['invalid_text','Text']]);
    assert.equal(first.values[0], 9007199254740993n); assert.equal(first.values[1], 1);
    assert.deepEqual(first.values[2], Uint8Array.of(255));
    const second = await statement.getTyped(); assert.ok(second);
    assert.deepEqual(second.columns.map(c => c.type), ['Integer','Null','Text']);
    assert.deepEqual(second.values[2], new TextEncoder().encode('中文'));
    assert.equal(await statement.getTyped(), undefined);
    await statement.reset(); await statement.bind([]);
    assert.deepEqual(await statement.getTyped(), first);
  } finally {await statement.finalize(); await db.close();}
});

test('native binding preserves negative zero as REAL before SQL evaluates the parameter', async () => {
  const db = await openFixtureConnection();
  const statement = await db.prepare('select ?1 as signed_zero');
  try {
    assert.ok(statement.getTyped); await statement.bind([-0]);
    const row = await statement.getTyped(); assert.ok(row);
    assert.equal(row.columns[0]?.type, 'Real'); assert.ok(Object.is(row.values[0], -0));
  } finally {await statement.finalize(); await db.close();}
});

test('worker boundary preserves a native negative zero REAL result', async () => {
  const db = await WorkerConnection.open(':memory:', {
    libraryPath: sqliteLibraryResource(process.platform, process.env.RESEARCH_ASSISTANT_SQLITE_LIBRARY),
  });
  try {
    const row = await db.get<{signed_zero: number}>('select -0.0 as signed_zero');
    assert.ok(row);
    assert.ok(Object.is(row.signed_zero, -0));
  } finally {await db.close();}
});

test('typed worker rows reject mismatched storage metadata before exposing a value', () => {
  for (const value of [
    {values: [1], columns: [{name: 'n', type: 'Integer'}]},
    {values: ['already decoded'], columns: [{name: 'n', type: 'Text'}]},
    {values: [1n], columns: []},
    {values: [null], columns: [{name: 'n', type: 'Blob'}]},
  ]) assert.throws(() => typedRow(value), {message: 'SQLITE_WORKER_TYPED_ROW_INVALID'});
});
