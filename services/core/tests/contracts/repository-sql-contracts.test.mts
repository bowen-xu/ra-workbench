import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import {inheritForFork} from '../../src/agent/repository/context-windows/initial-metadata.mts';
import {migratedConnection} from '../original/notes/document-save-fixture.mts';
import {integer} from '../../src/storage/sql-values.mts';

test('legacy schemas without initial metadata support fork inheritance with both integer modes', async t => {
  for (const mode of ['number', 'bigint'] as const) {
    const db = await sqlite3.open(':memory:');
    try {
      db.configure('integerMode', mode);
      await inheritForFork(db, randomUUID(), randomUUID(), randomUUID(), randomUUID(), 0n);
      assert.equal(db.inTransaction, false);
    } finally {await db.close();}
  }
});

test('deployed schema with no parent metadata leaves child snapshots and caller transaction unchanged', async t => {
  const db = await migratedConnection(t);
  await db.exec('BEGIN DEFERRED');
  try {
    await inheritForFork(db, randomUUID(), randomUUID(), randomUUID(), randomUUID(), 0n);
    assert.equal(db.inTransaction, true);
    const row = await db.get('select count(*) as count from agent_initial_window_metadata');
    assert.ok(row); assert.equal(integer(row.count), 0n);
  } finally {await db.exec('ROLLBACK');}
});
