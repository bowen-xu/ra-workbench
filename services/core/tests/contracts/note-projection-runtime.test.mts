import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {test} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import {noteCollationVersion, noteNormalizationVersion} from '@research-assistant/note-query';
import {openNoteProjectionRuntime, NoteProjectionRuntimeError} from '../../src/notes/catalog/node-runtime.mts';
import {projectionRuntimeFor, registerProjectionFunctions} from '../../src/notes/catalog/text-projection.mts';

test('warmed candidate supplies real synchronous SQLite projection callbacks', async () => {
  using runtime = await openNoteProjectionRuntime();
  const sql = await sqlite3.open(':memory:');
  try {
    registerProjectionFunctions(sql, runtime);
    assert.equal(runtime.collation.collationVersion, noteCollationVersion);
    assert.equal(runtime.text.normalizationVersion, noteNormalizationVersion);
    await sql.exec(`pragma trusted_schema=off;
      create table projection_fixture(title text, folded text, key blob);
      create trigger projection_fixture_insert after insert on projection_fixture begin
        update projection_fixture set folded=ra_note_fold_v1(new.title),key=ra_note_sort_key_v1(new.title) where rowid=new.rowid;
      end;
      insert into projection_fixture(title) values('笔记10'),('笔记2'),('ÉCOLE');`);
    assert.deepEqual((await sql.all('select title from projection_fixture order by key')).map(row => row.title), ['笔记2', '笔记10', 'ÉCOLE']);
    assert.equal((await sql.get("select folded from projection_fixture where title='ÉCOLE'"))?.folded, 'école');
    assert.equal((await sql.get("select hex(ra_note_sort_key_v1('笔记2')) as key"))?.key, '532369C20F04');
    assert.deepEqual(runtime.collation.sortKey('ÉCOLE'), runtime.collation.sortKey('ecole'));
    assert.deepEqual(runtime.collation.sortKey('a\0b'), runtime.collation.sortKey('ab'));
    assert.equal(runtime.text.displayTitle('\n 标题 \n正文', '', 'fallback'), '标题');
    assert.equal((await sql.get("select ra_note_utc_millis_v1('1970-01-01T00:00:00Z') as time"))?.time, 0);
  } finally {await sql.close();}
});

test('repeated migration registration borrows the same warmed owner and rejects replacement', async () => {
  using runtime = await openNoteProjectionRuntime();
  using other = await openNoteProjectionRuntime();
  const sql = await sqlite3.open(':memory:');
  try {
    assert.throws(() => registerProjectionFunctions(sql), /note_catalog_projection_runtime_missing/u);
    registerProjectionFunctions(sql, runtime);
    registerProjectionFunctions(sql);
    registerProjectionFunctions(sql, runtime);
    assert.equal(projectionRuntimeFor(sql), runtime);
    assert.throws(() => registerProjectionFunctions(sql, other), /note_catalog_projection_runtime_conflict/u);
    assert.equal(projectionRuntimeFor(sql), runtime);
    assert.equal((await sql.get("select hex(ra_note_sort_key_v1('笔记2')) as key"))?.key, '532369C20F04');
  } finally {await sql.close();}
});

test('closing the physical owner invalidates borrowed callbacks and is idempotent', async () => {
  using runtime = await openNoteProjectionRuntime();
  const sql = await sqlite3.open(':memory:');
  try {
    registerProjectionFunctions(sql, runtime);
    runtime.close();
    runtime.close();
    const closed = (error: unknown): boolean => error instanceof NoteProjectionRuntimeError && error.code === 'note_query_runtime_closed';
    assert.throws(() => runtime.text.fold('A'), closed);
    assert.throws(() => runtime.collation.sortKey('A'), closed);
    await assert.rejects(sql.get("select ra_note_sort_key_v1('A')"), /note_query_runtime_closed/u);
  } finally {await sql.close();}
});

test('initialization validates local extension bytes and preserves cancellation', async () => {
  const directory = await mkdtemp(fileURLToPath(new URL('../../../../.tmp/note-query-runtime-', import.meta.url)));
  try {
    const artifact = path.join(directory, 'icu.wasm');
    await writeFile(artifact, 'corrupt extension');
    await assert.rejects(openNoteProjectionRuntime({extensionFile: artifact}), (error: unknown) => error instanceof NoteProjectionRuntimeError && error.code === 'note_query_extension_integrity');
    await assert.rejects(openNoteProjectionRuntime({extensionFile: path.join(directory, 'missing.wasm')}), (error: unknown) => error instanceof NoteProjectionRuntimeError && error.code === 'note_query_extension_unavailable' && error.cause instanceof Error);
    const reason = new Error('synthetic cancellation');
    await assert.rejects(openNoteProjectionRuntime({signal: AbortSignal.abort(reason)}), error => error === reason);
  } finally {await rm(directory, {recursive: true, force: true});}
});
