import assert from 'node:assert/strict';
import {test, type TestContext} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import {requiredRow as aiRow} from '../../src/ai/sql-values.mts';
import {requiredRow as noteRow, readValue} from '../../src/notes/sql-values.mts';
import {query as structuredQuery, execute as structuredExecute} from '../../src/structured-resources/sql-values.mts';
import {query as analysisQuery, text as analysisText} from '../../src/runtime-plugins/literature-analysis/sqlite-rows.mts';
import {textRows} from '../../src/runtime-plugins/literature-browser-capture/execute.mts';
import {reconcile, read} from '../../src/agent/repository/mcp-approvals.mts';
import {hasReferences, ensureBackfillComplete} from '../../src/content/references.mts';
import {openFixtureConnection} from '../original/agent/sqlite-fixture-owner.mts';
import {migratedConnection} from '../original/notes/document-save-fixture.mts';
import {CaptureFailure} from '../../src/runtime-plugins/literature-browser-capture/failure.mts';
import {ContentError} from '../../src/content/error.mts';
import {SafeDatabaseError} from '../../src/runtime-plugins/native/safe-database-error.mts';

async function open(t: TestContext) {const db = await sqlite3.open(':memory:'); t.after(() => db.close()); return db;}

test('Core row readers bind frozen parameters without losing wide integers, NUL text or BLOBs', async t => {
  const db = await open(t), blob = Buffer.from([0, 255, 128]), text = 'synthetic\0中文'; db.configure('integerMode', 'mixed');
  const values = Object.freeze([9007199254740993n, text, blob, 1.25, null, true]);
  const sql = 'select ?1 as exact,?2 as text,?3 as blob,?4 as real,?5 as absent,?6 as enabled';
  for (const read of [aiRow, noteRow]) {
    const row = await read(db, sql, values);
    assert.equal(row.exact, 9007199254740993n); assert.equal(row.text, text);
    assert.deepEqual(row.blob, blob); assert.equal(row.real, 1.25); assert.equal(row.absent, null); assert.equal(row.enabled, 1);
    assert.equal(readValue(row, 'blob'), row.blob); assert.equal(readValue(row, 'exact'), 9007199254740993n);
    assert.equal(readValue(row, 'absent'), null); assert.equal(readValue(row, 'text'), text); assert.equal(readValue(row, 'real'), 1.25);
  }
  assert.deepEqual(values, [9007199254740993n, text, blob, 1.25, null, true]);
  for (const value of [undefined, {}, [], new Date(0), true]) assert.throws(() => readValue({value}, 'value'), /expected SQLite value/);
});

for (const mode of ['number', 'mixed', 'bigint'] as const) test(`structured SQL restores ${mode} mode after reads and decoder failure`, async t => {
  const db = await open(t); db.configure('integerMode', mode);
  const parameters = Object.freeze([9007199254740993n, true, Buffer.from([255])]);
  assert.deepEqual(await structuredQuery(db, 'select ?1,?2,?3', parameters, row => [...row]), [[9007199254740993n, 1n, Buffer.from([255])]]);
  assert.equal(db.integerMode, mode);
  const failure = new Error('synthetic decoder failure');
  await assert.rejects(structuredQuery(db, 'select ?1', parameters.slice(0, 1), () => {throw failure;}));
  assert.equal(db.integerMode, mode);
  await db.exec('create table fixture(value integer)');
  assert.equal(await structuredExecute(db, 'insert into fixture values(?1)', Object.freeze([true])), 1n);
  assert.equal(db.inTransaction, false);
});

test('ordinal readers and first-row capture retain duplicate columns and stop before later SQL failure', async () => {
  const db = await openFixtureConnection();
  const rows: (readonly unknown[])[] = [];
  for await (const row of analysisQuery(db, 'select ?1 as same,?2 as same', Object.freeze(['one', 'two']))) rows.push([analysisText(row, 0), analysisText(row, 1)]);
  assert.deepEqual(rows, [['one', 'two']]);
  const sql = "select ?1 union all select abs(-9223372036854775808)";
  assert.deepEqual(await textRows(db, sql, Object.freeze(['first']), 1, true), [['first']]);
  await assert.rejects(textRows(db, sql, Object.freeze(['first']), 1, false), cause => {
    assert.ok(cause instanceof CaptureFailure && cause.kind === 'Database');
    assert.ok(cause.original instanceof SafeDatabaseError);
    assert.equal(cause.original.sqliteExtendedCode, 1); assert.equal(cause.original.phase, 'browser-capture');
    assert.equal(cause.code(), 'storage_error'); return true;
  });
});

test('approval reconciliation and content references use the same migrated physical connection', async t => {
  const db = await migratedConnection(t);
  const configured = Object.freeze(['kept', 'new']), approvals = Object.freeze([
    {server_id: 'kept', environment_id: 'environment', revision: 'revision'},
    {server_id: 'new', environment_id: 'environment', revision: 'revision'},
  ]);
  await reconcile(db, configured, approvals); assert.deepEqual(await read(db, 'kept'), approvals[0]);
  await reconcile(db, Object.freeze(['new']), Object.freeze([approvals[1]!])); assert.equal(await read(db, 'kept'), null);
  await assert.rejects(ensureBackfillComplete(db), cause => cause instanceof ContentError && cause.kind === 'BackfillBlocked');
  assert.equal(await hasReferences(db, 'a'.repeat(64)), false);
  assert.equal(db.inTransaction, false); assert.deepEqual(configured, ['kept', 'new']);
});
