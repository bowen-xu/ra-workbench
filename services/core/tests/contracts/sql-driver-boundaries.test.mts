import assert from 'node:assert/strict';
import {test, type TestContext} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import {query as matrixQuery} from '../../src/runtime-plugins/literature-matrix/repository.mts';
import {Row, optional} from '../../src/runtime-plugins/literature-reading-units/data.mts';

async function database(t: TestContext) {const db = await sqlite3.open(':memory:'); t.after(async () => {await db.close();}); return db;}

test('the SQLite driver exposes ordered columns and exact integer values without losing duplicate names', async t => {
  const db = await database(t); db.configure('integerMode', 'bigint');
  const statement = await db.prepare(`select 9223372036854775807 as exact_integer, 1.25 as real_value, null as missing_value,
    'first' as duplicate, 'last' as duplicate, 'own' as __proto__`);
  try {
    assert.deepEqual(statement.columns?.map(column => column.name), ['exact_integer', 'real_value', 'missing_value', 'duplicate', 'duplicate', '__proto__']);
    assert.deepEqual(await statement.get({rowMode: 'array'}), [9223372036854775807n, 1.25, null, 'first', 'last', 'own']);
    assert.equal(await statement.get({rowMode: 'array'}), undefined);
  } finally {await statement.finalize();}
  assert.equal(db.integerMode, 'bigint');
});

test('the SQLite driver keeps its REAL, lossy UTF-8 and literal BOM behavior', async t => {
  const db = await database(t);
  const statement = await db.prepare(`select 1e999 as nonfinite, cast(x'ff' as text) as invalid_utf8, cast(x'efbbbf78' as text) as bom_text`);
  try {assert.deepEqual(await statement.get({rowMode: 'array'}), [Infinity, '�', '\ufeffx']);}
  finally {await statement.finalize();}
});

test('ordinal matrix reads preserve duplicate columns and restore integer mode after first-row and decode failure', async t => {
  const db = await database(t); db.configure('integerMode', 'mixed');
  assert.deepEqual(await matrixQuery(db, 'select ?1 as same, ?2 as same union all select ?2, ?1', ['first', 9223372036854775807n], row => [...row], true), [['first', 9223372036854775807n]]);
  assert.equal(db.integerMode, 'mixed');
  await assert.rejects(matrixQuery(db, 'select 1', [], () => {throw new Error('synthetic decoder refusal');}));
  assert.equal(db.integerMode, 'mixed'); assert.deepEqual(await db.get('select 1 as value'), {value: 1});
});

test('reading unit null arguments use the public DataValue null representation', () => {
  assert.deepEqual(optional(null), {kind: 'null', value: null});
  assert.equal(new Row([optional(null), optional('text')]).optionalText(), null);
  assert.equal(new Row([optional('text')]).optionalText(), 'text');
});
