import assert from 'node:assert/strict';
import {test, type TestContext} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import {isJsonObject} from '@research-assistant/workbench-backend-sdk/json-wire';
import {capture} from '../../src/runtime-plugins/literature-export/capture.mts';
import {ResearchExportError} from '../../src/runtime-plugins/literature-export/index.mts';
import {ResearchExportManager} from '../../src/runtime-plugins/literature-export/manager.mts';
import {query as matrixQuery} from '../../src/runtime-plugins/literature-matrix/repository.mts';
import {Row, optional} from '../../src/runtime-plugins/literature-reading-units/data.mts';

async function database(t: TestContext) {const db = await sqlite3.open(':memory:'); t.after(async () => {await db.close();}); return db;}

test('research capture reads actual driver columns, exact integers, JSON and original dataset order', async t => {
  const db = await database(t); db.configure('integerMode', 'number');
  const snapshot = await capture(db, {statements: [
    ['first', `select 9223372036854775807 as exact_integer, 1.25 as real_value, null as missing_value, '{"exact":18446744073709551615}' as payload_json, 'Synthetic' as user_title`],
    ['second', `select 'first' as duplicate, 'last' as duplicate, 'own' as __proto__`],
  ]}, new ResearchExportManager());
  assert.match(snapshot.exportedAt, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u);
  assert.deepEqual(snapshot.datasets.map(value => value.name), ['first', 'second']);
  assert.deepEqual(snapshot.datasets[0]?.records, [{exactInteger: 9223372036854775807n, realValue: 1.25, missingValue: null, payload: {exact: 18446744073709551615n}, userTitle: 'Synthetic'}]);
  const second = snapshot.datasets[1]?.records[0]; assert.ok(isJsonObject(second));
  assert.equal(second.duplicate, 'last'); assert.equal(Object.hasOwn(second, 'Proto'), true); assert.equal(second.Proto, 'own');
  assert.equal(db.integerMode, 'number');
});

test('research capture matches SQLite REAL and lossy UTF-8 behavior without stripping literal BOM text', async t => {
  const db = await database(t);
  const snapshot = await capture(db, {statements: [['text', `select 1e999 as nonfinite, cast(x'ff' as text) as invalid_utf8, cast(x'efbbbf78' as text) as bom_text`]]}, new ResearchExportManager());
  assert.deepEqual(snapshot.datasets[0]?.records, [{nonfinite: null, invalidUtf8: '�', bomText: '\ufeffx'}]);
});

test('research capture rejects malformed JSON and BLOB columns and restores the driver mode on failure', async t => {
  const db = await database(t); db.configure('integerMode', 'mixed');
  for (const sql of ["select 'invalid json' as payload_json", "select x'01' as blob_value"]) {
    await assert.rejects(capture(db, {statements: [['synthetic', sql]]}, new ResearchExportManager()), error => {
      assert.ok(error instanceof ResearchExportError); assert.equal(error.kind, 'Database');
      assert.ok(error.original instanceof Error); assert.ok('column' in error.original); assert.equal(error.original.column, 0); return true;
    });
    assert.equal(db.integerMode, 'mixed');
    assert.deepEqual(await db.get('select 1 as value'), {value: 1});
  }
});

test('cancellation after stepping a row takes precedence over that row conversion failure', async t => {
  const db = await database(t), manager = new ResearchExportManager(); manager.begin();
  const original = manager.checkCancelled.bind(manager); let checks = 0;
  t.mock.method(manager, 'checkCancelled', () => {if (++checks === 2) assert.equal(manager.cancel(), true); original();});
  await assert.rejects(capture(db, {statements: [['synthetic', "select 'invalid json' as payload_json"]]}, manager), error => error instanceof ResearchExportError && error.kind === 'Cancelled');
  assert.equal(checks, 2); manager.finish();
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
