import assert from 'node:assert/strict';
import {test} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import type {Connection} from '../../src/storage/connection.mts';
import {NativeConnection} from '../../src/storage/native-sqlite/connection.mts';
import {WorkerConnection} from '../../src/storage/native-sqlite/worker-connection.mts';
import {NativeSqliteError} from '../../src/storage/native-sqlite/types.mts';
import {decodeFailure, failure} from '../../src/storage/native-sqlite/worker-protocol.mts';
import {sqlInputDiagnostic, isMissingSqlColumn} from '../../src/storage/sql-input-error.mts';
import {loadDocumentValue} from '../../src/notes/document-repository.mts';
import {sqliteLibraryResource} from '../../src/app/sqlite-library-resource.mts';

const libraryPath = sqliteLibraryResource(process.platform, process.env.RESEARCH_ASSISTANT_SQLITE_LIBRARY);
const adapters: Readonly<Record<string, () => Promise<Connection>>> = {
  native: () => NativeConnection.open(':memory:', {libraryPath}),
  worker: () => WorkerConnection.open(':memory:', {libraryPath}),
  compatibility: () => sqlite3.open(':memory:'),
};

for (const [name, open] of Object.entries(adapters)) {
  test(`renamed trigger bodies target the canonical table on ${name}`, async t => {
    const db = await open(); t.after(async () => {if (db.open) await db.close();});
    const policy = await db.get('pragma legacy_alter_table');
    assert.ok(policy?.legacy_alter_table === 0 || policy?.legacy_alter_table === 0n);
    await db.exec(`create table old_body(id integer primary key,body text);
      create table request(id integer primary key);
      create trigger body_projection after insert on request begin
        insert into old_body values(new.id,'retained body'); end;
      alter table old_body rename to canonical_body;
      create view old_body as select * from canonical_body;
      insert into request values(1);`);
    assert.deepEqual(await db.get('select body from canonical_body where id=1'), {body: 'retained body'});
    const trigger = await db.get("select sql from sqlite_schema where name='body_projection'");
    assert.ok(typeof trigger?.sql === 'string' && trigger.sql.includes('canonical_body'));
  });
  test(`deployed note headers retain the original narrow read fallback on ${name}`, async t => {
    const db = await open(); t.after(async () => {if (db.open) await db.close();});
    db.configure('integerMode', 'mixed');
    await db.exec(`create table note_pages(id text primary key, schema_version integer, title text);
      create table note_blocks(id text, page_id text, scope_kind text, status text,
        parent_block_id text, position integer, block_type text, props_json text, content_json text);
      insert into note_pages values('original',1,'Retained metadata title');`);
    const changes = db.totalChanges;
    assert.deepEqual(await loadDocumentValue(db, 'original'), {
      schemaVersion: 1n, pageId: 'original', title: 'Retained metadata title', blocks: [],
    });
    assert.equal(db.totalChanges, changes);
    await db.exec("alter table note_pages add column document_title text; update note_pages set document_title='Canonical body title';");
    assert.equal((await loadDocumentValue(db, 'original')).title, 'Canonical body title');
    await db.exec('alter table note_pages rename column schema_version to malformed_schema');
    await assert.rejects(loadDocumentValue(db, 'original'), cause => isMissingSqlColumn(cause, 'schema_version'));
    const io = Object.assign(new Error('no such column: document_title'), {code: 'SQLITE_IOERR'});
    const get = t.mock.method(db, 'get', async () => {throw io;});
    await assert.rejects(loadDocumentValue(db, 'original'), cause => cause === io);
    assert.equal(get.mock.callCount(), 1);
  });
}

test('SQL prepare metadata crosses the private worker port without arbitrary engine text', () => {
  const input = sqlInputDiagnostic('no such column: document_title');
  assert.deepEqual(input, {kind: 'missing-column', column: 'document_title'});
  const original = new NativeSqliteError(1, 'prepare', {input});
  const decoded = decodeFailure(structuredClone(failure(original)), new Map());
  assert.equal(isMissingSqlColumn(decoded, 'document_title'), true);
  assert.equal(original.message.includes('document_title'), false);
  const copied = decodeFailure(structuredClone(failure(original)), new Map());
  assert.ok(isMissingSqlColumn(copied, 'document_title'));
  assert.ok(copied instanceof NativeSqliteError);
  assert.equal(copied.message, 'SQLITE_ERROR: prepare (sqliteExtendedCode=1)');
  for (const message of ['near "synthetic private text": syntax error', 'no such column: ' + 'x'.repeat(129), 'no such column: private text', 'no such column: document_title\0']) {
    assert.equal(sqlInputDiagnostic(message), undefined);
  }
  const invalid = decodeFailure({kind: 'sqlite', errno: 10, operation: 'prepare', input}, new Map());
  assert.ok(invalid instanceof Error && invalid.message === 'SQLITE_WORKER_FAILURE_INVALID');
});
