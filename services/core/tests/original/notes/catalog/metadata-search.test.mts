import {assert, test, migratedConnection, insertPaperFixture, reading, jsonString, openDatabase, migrateThrough, migrate, integer, text, fileDatabase, query, readText} from './helpers.mts';
import type {Connection, SqlRow} from './helpers.mts';
import {NoteSearchQuerySerde} from '../../../../src/notes/model.mts';
import {encodeCanonicalJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {searchFrom} from '../../../../src/notes/catalog/legacy-search.mts';
import {queryFrom, queryWithPreparationBudget} from '../../../../src/notes/catalog/index.mts';
import {rebuildNoteIndexFrom} from '../../../../src/notes/search.mts';
import {readingNoteMetadataFrom} from '../../../../src/notes/reading-note-repository.mts';
import {NotesError} from '../../../../src/notes/error.mts';
async function fixture(db: Connection): Promise<string> {
  await insertPaperFixture(db); const page = await reading(db, 'highlight', 'source quote');
  await db.exec(`insert into tags(id,name) values('tag','oldtagtoken');
      insert into research_projects(id,title,summary,created_at) values('project','oldprojecttoken','','now');
      insert into creators(id,family_name,given_name) values('creator','Oldfamilytoken','Given');
      insert into item_creators(item_id,creator_id,role,position) values('paper-1','creator','author',0);`);
  await db.run("insert into note_page_tags(page_id,tag_id) values(?1,'tag')", [page]); await db.run("insert into project_note_pages(project_id,page_id,added_at) values('project',?1,'now')", [page]); return page;
}
async function hits(db: Connection, search: string): Promise<number> {return (await searchFrom(db, NoteSearchQuerySerde.decode(encodeCanonicalJsonValue({search, limit: 20n})))).items.length;}
async function authority(db: Connection): Promise<readonly [bigint, string[]]> {return [await integer(db, 'select sum(revision) from note_pages'), (await db.all('select content_json from note_blocks order by id', []) as SqlRow[]).map(row => readText(row, 'content_json'))];}
async function integrity(db: Connection): Promise<void> {await db.run("insert into note_catalog_metadata_search(note_catalog_metadata_search,rank) values('integrity-check',1)", []);}
const pending = (db: Connection) => integer(db, 'select count(*) from note_catalog_metadata_pending');
test('metadata_fields_update_incrementally_and_roll_back_with_their_canonical_metadata', async context => {
  const db = await migratedConnection(context), page = await fixture(db), before = await authority(db);
  for (const term of ['oldtagtoken', 'oldprojecttoken', 'Oldfamilytoken']) assert.equal(await hits(db, term), 1, term);
  await db.exec('BEGIN DEFERRED'); try {await db.run("update tags set name='rollbacktoken' where id='tag'", []);} finally {await db.exec('ROLLBACK');}
  assert.equal(await hits(db, 'rollbacktoken'), 0); assert.equal(await hits(db, 'oldtagtoken'), 1);
  await db.exec("update tags set name='newtagtoken' where id='tag'; update research_projects set title='newprojecttoken' where id='project'; update creators set family_name='Newfamilytoken' where id='creator';");
  for (const term of ['oldtagtoken', 'oldprojecttoken', 'Oldfamilytoken']) assert.equal(await hits(db, term), 0, term);
  for (const term of ['newtagtoken', 'newprojecttoken', 'Newfamilytoken']) assert.equal(await hits(db, term), 1, term);
  await db.run("update creators set literal_name='Corporateauthortoken' where id='creator'", []); assert.equal(await hits(db, 'Corporateauthortoken'), 1); assert.equal(await hits(db, 'Newfamilytoken'), 0, 'literal names retain the original author precedence');
  await db.run('delete from note_page_tags where page_id=?1', [page]); await db.run('delete from project_note_pages where page_id=?1', [page]); await db.run("delete from item_creators where item_id='paper-1'", []);
  for (const term of ['newtagtoken', 'newprojecttoken', 'Newfamilytoken']) assert.equal(await hits(db, term), 0, term); assert.equal(await hits(db, 'Corporateauthortoken'), 0); assert.deepEqual(await authority(db), before); await integrity(db);
});
test('source_state_is_searchable_and_follows_paper_lifecycle_without_rebuilding', async context => {
  const db = await migratedConnection(context), page = await fixture(db), state = (await readingNoteMetadataFrom(db, page)).source.state; assert.equal(await hits(db, state), 1);
  await db.run("update bibliographic_items set trashed_at='now' where id='paper-1'", []); assert.equal(await hits(db, 'paper_in_trash'), 1); assert.equal(await hits(db, state), 0);
  await db.run("update bibliographic_items set trashed_at=null where id='paper-1'", []); assert.equal(await hits(db, 'paper_in_trash'), 0); assert.equal(await hits(db, state), 1);
  await db.run("insert into content_objects(sha256,relative_path,mime_type,byte_size,created_at) values(?1,'bb/changed.pdf','application/pdf',10,'now')", ['b'.repeat(64)]); await db.run("update attachments set content_sha256=?1 where id='attachment-1'", ['b'.repeat(64)]); assert.equal(await hits(db, 'needs_relocation'), 1); assert.equal(await hits(db, state), 0);
  await db.run("delete from bibliographic_items where id='paper-1'", []); assert.equal(await hits(db, 'unavailable'), 1); assert.equal(await hits(db, 'needs_relocation'), 0); assert.equal(await hits(db, 'Oldfamilytoken'), 0); await integrity(db);
});
test('metadata_203_upgrades_the_frozen_202_schema_and_reopens_without_rewriting_documents', async context => {
  const file = await fileDatabase(context, 'note-metadata-upgrade-'); let db = file.db; await migrateThrough(db, 202); await fixture(db); const before = await authority(db); await rebuildNoteIndexFrom(db);
  assert.equal(await integer(db, "select count(*) from note_search where note_search match 'oldtagtoken'"), 1n, 'the old search contract includes tag names'); await migrate(db);
  for (const term of ['oldtagtoken', 'oldprojecttoken', 'Oldfamilytoken']) assert.equal(await hits(db, term), 1, term); assert.deepEqual(await authority(db), before); await integrity(db);
  db = await file.reopen(); await migrate(db); assert.deepEqual(await authority(db), before); assert.equal(await hits(db, 'oldtagtoken'), 1);
});
test('metadata_203_failure_preserves_the_old_projection_schema_and_allows_retry', async context => {
  const db = await openDatabase(); context.after(() => db.close()); await migrateThrough(db, 202); await fixture(db); const before = await authority(db), oldView = await text(db, "select sql from sqlite_schema where name='note_catalog_metadata_text_values'");
  await db.exec('create index note_catalog_attachment_reverse on reading_note_sources(attachment_id_snapshot);'); await assert.rejects(migrate(db)); assert.equal(await integer(db, 'select max(version) from schema_migrations'), 202n); assert.deepEqual(await authority(db), before); assert.equal(await text(db, "select sql from sqlite_schema where name='note_catalog_metadata_text_values'"), oldView);
  await db.exec('drop index note_catalog_attachment_reverse'); await migrate(db); assert.equal(await hits(db, 'oldtagtoken'), 1); assert.deepEqual(await authority(db), before);
});
test('old_metadata_preparation_is_deferred_batched_and_resumable_after_failure', async context => {
  const db = await openDatabase(); context.after(() => db.close()); await migrateThrough(db, 202); await fixture(db);
  for (let i = 0; i < 250; i++) await db.run("insert into note_pages(id,title,created_at,updated_at) values(?1,'metadata','2026-10-24T00:00:00Z','2026-10-24T00:00:00Z')", [`pending-${String(i).padStart(4, '0')}`]);
  const before = await authority(db); await db.run("update note_pages set status='archived' where id='pending-0248'", []); await db.run("update note_pages set status='trashed' where id='pending-0249'", []); const sizeBefore = await integer(db, 'select sum(length(search_text)) from note_catalog_metadata_text'); await migrate(db);
  assert.equal(await pending(db), 251n); assert.equal(await integer(db, 'select sum(length(search_text)) from note_catalog_metadata_text'), sizeBefore); assert.equal((await queryFrom(db, query())).items.length, 20); assert.equal(await pending(db), 251n, 'browsing cannot start the search metadata preparation');
  await db.exec("create trigger fail_metadata_batch before delete on note_catalog_metadata_pending when old.page_id='pending-0100' begin select raise(abort,'synthetic metadata batch failure'); end;"); await assert.rejects(searchFrom(db, NoteSearchQuerySerde.decode(encodeCanonicalJsonValue({search: 'oldtagtoken'})))); assert.equal(await pending(db), 151n, 'only the first 100-row transaction may commit'); assert.deepEqual(await authority(db), before);
  await db.exec('drop trigger fail_metadata_batch'); assert.equal(await hits(db, 'oldtagtoken'), 1); assert.equal(await pending(db), 2n, 'active search must leave archived/trash preparation pending'); await queryFrom(db, {...query(), search: 'oldtagtoken', view: 'archive'}); assert.equal(await pending(db), 1n, 'global live search still excludes trash preparation'); await queryFrom(db, {...query(), search: 'oldtagtoken', view: 'trash'}); assert.equal(await pending(db), 0n); assert.deepEqual(await authority(db), before); await integrity(db);
});
test('native_catalog_dispatch_prepares_one_batch_and_resumes_after_reopen', async context => {
  const file = await fileDatabase(context, 'catalog-'); let db = file.db; await migrateThrough(db, 202); await fixture(db); for (let i = 0; i < 250; i++) await db.run("insert into note_pages(id,title,created_at,updated_at) values(?1,'metadata','2026-10-24T00:00:00Z','2026-10-24T00:00:00Z')", [`pending-${String(i).padStart(4, '0')}`]);
  const before = await authority(db); await migrate(db); const input = () => ({...query(), search: 'oldtagtoken'}), preparing = (error: unknown): boolean => error instanceof NotesError && error.kind === 'CatalogPreparing';
  assert.equal(await pending(db), 251n); await assert.rejects(queryWithPreparationBudget(db, input(), 1n), preparing); assert.equal(await pending(db), 151n); assert.deepEqual(await authority(db), before);
  db = await file.reopen(); await migrate(db); assert.equal(await pending(db), 151n); await db.exec("create trigger fail_native_batch before delete on note_catalog_metadata_pending begin select raise(abort,'synthetic batch failure'); end;");
  await assert.rejects(queryWithPreparationBudget(db, input(), 1n), (error: unknown) => error instanceof NotesError && error.kind === 'Database'); assert.equal(await pending(db), 151n);
  await db.exec('drop trigger fail_native_batch'); await assert.rejects(queryWithPreparationBudget(db, input(), 1n), preparing); assert.equal(await pending(db), 51n);
  const result = await queryWithPreparationBudget(db, input(), 1n); assert.equal(result.items.length, 1); assert.equal(await pending(db), 0n); assert.deepEqual(await authority(db), before); const hot = await queryWithPreparationBudget(db, input(), 1n); assert.equal(hot.items.length, 1); assert.equal(hot.revision, result.revision); await integrity(db);
});
