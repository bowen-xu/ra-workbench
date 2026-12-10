// Original catalog/tests.rs: all six regressions and exact statement counters.
import {assert, test, query, seed, reading, insertSourceFixture, migratedConnection, openDatabase, migrate, migrateThrough, fileDatabase, text, integer, rollback, measure, plan, jsonString} from './helpers.mts';
import {queryFrom, querySql} from '../../../../src/notes/catalog/index.mts';
import {PageCatalogQuerySerde, PageCatalogPageSerde} from '../../../../src/notes/catalog/model.mts';
import {NotesCommandError, NotesError} from '../../../../src/notes/error.mts';
import {jsonField} from '../../../../src/notes/sql-values.mts';
import {writeShape} from '@research-assistant/workbench-backend-sdk/serde';
import {utcMillis} from '../../../../src/notes/catalog/order-keys.mts';
test('catalog_upgrade_from_192_preserves_bodies_and_reopens', async context => {
  const file = await fileDatabase(context, 'note-catalog-upgrade-'); let db = file.db; await migrateThrough(db, 192); await seed(db, 30); await insertSourceFixture(db);
  const readingId = await reading(db, 'highlight', '原始摘录'), before = await text(db, "select group_concat(plain_text,'|') from note_blocks");
  await migrate(db); const result = await queryFrom(db, query()); assert.equal(result.items.length, 20);
  const header = await queryFrom(db, {...query(), category: 'dependent'}); assert.equal(header.items.length, 1); assert.equal(header.items[0]?.title, '第一行标题'); assert.equal(header.items[0]?.id, `page:${readingId}`);
  assert.equal(header.items[0]?.target.kind, 'reading'); assert.equal(header.items[0]?.target.pageId, readingId);
  assert.equal(await text(db, "select group_concat(plain_text,'|') from note_blocks"), before); assert.equal(await integer(db, 'select count(*) from schema_migrations where version<=192'), 192n);
  db = await file.reopen(); await migrate(db); assert.equal((await queryFrom(db, query())).items[0]?.id, result.items[0]?.id); assert.equal(await text(db, 'pragma integrity_check'), 'ok'); assert.deepEqual(await db.all('pragma foreign_key_check'), []);
});
test('catalog_recent_uses_an_index_and_reads_only_a_page_of_headers', async context => {
  const db = await openDatabase(); context.after(() => db.close()); await migrateThrough(db, 192); await seed(db, 2400); await migrate(db);
  const result = await queryFrom(db, query()); assert.equal(result.items.length, 20); assert.equal(result.items[0]?.id, 'page:page-02399'); assert.ok(result.items.every(item => item.snippet === ''));
  assert.equal((await queryFrom(db, {...query(), cursor: result.nextCursor})).items[0]?.id, 'page:page-02379');
  for (const category of [false, true]) {
    const sql = querySql(false, category); assert.ok(!sql.includes('note_blocks')); assert.ok(!sql.includes('note_search'));
    const parameters = ['active', 9223372036854775807n, '', 21n, ...(category ? ['independent'] : [])], result = await measure(db, sql, parameters);
    assert.equal(result.rows.length, 21); assert.equal(result.fullscan, 0); assert.ok(result.steps < 1000);
    const explained = await plan(db, sql, Array(category ? 5 : 4).fill(null)); assert.ok(explained.includes(category ? 'note_catalog_category_recent_utc' : 'note_catalog_recent_utc'), explained); assert.ok(!explained.includes('TEMP B-TREE'), explained);
  }
});
test('catalog_headers_track_metadata_sources_favorites_and_body_title_atomically', async context => {
  const db = await migratedConnection(context); await seed(db, 2); await insertSourceFixture(db);
  const dependent = await reading(db, 'annotation', '引用'), independent = await reading(db, 'page_note', ''); assert.equal((await queryFrom(db, query())).items.length, 4);
  assert.equal((await queryFrom(db, {...query(), category: 'independent'})).items.length, 3);
  await db.run('update note_pages set is_favorite=1 where id=?1', [independent]); const favorites = await queryFrom(db, {...query(), view: 'favorites'}); assert.equal(favorites.items.length, 1); assert.equal(favorites.items[0]?.id, `page:${independent}`);
  await db.run("update note_blocks set plain_text='新标题',content_json=?2 where page_id=?1", [dependent, jsonString({kind: 'inline', items: [{type: 'text', text: '新标题', styles: []}]})]); await db.run('update note_pages set revision=revision+1 where id=?1', [dependent]);
  assert.equal((await queryFrom(db, {...query(), category: 'dependent'})).items[0]?.title, '新标题');
  await rollback(db, async tx => {await tx.run("update note_pages set title='不会提交',status='trashed' where id='page-00000'", []);}); assert.equal((await queryFrom(db, query())).items.length, 4);
  await db.run("update note_pages set status='archived' where id='page-00000'", []); assert.equal((await queryFrom(db, {...query(), view: 'archive'})).items[0]?.title, '笔记 0');
  await db.run('delete from note_pages where id=?1', [dependent]); assert.deepEqual((await queryFrom(db, {...query(), category: 'dependent'})).items, []);
});
test('catalog_cursor_is_bound_to_scope_and_committed_generation', async context => {
  const db = await migratedConnection(context); await seed(db, 25); const first = await queryFrom(db, query()), cursor = first.nextCursor; assert.ok(cursor !== null);
  await assert.rejects(queryFrom(db, {...query(), cursor, category: 'dependent'}), /note_catalog_cursor_scope/u);
  await db.run("update note_pages set title='renamed' where id='page-00000'", []); await assert.rejects(queryFrom(db, {...query(), cursor}), /note_catalog_changed/u); await assert.rejects(queryFrom(db, {...query(), cursor: '[]'}), /note_catalog_cursor_invalid/u); await assert.rejects(queryFrom(db, {...query(), limit: 201n}), /note_catalog_query_invalid/u);
});
test('catalog_tied_timestamp_seek_does_not_rescan_prior_pages', async context => {
  const db = await migratedConnection(context); await seed(db, 2400); await db.run("update note_pages set updated_at='2026-10-23T00:00:00Z'", []);
  const sql = querySql(false, false), result = await measure(db, sql, ['active', utcMillis('2026-10-23T00:00:00Z'), 'page-02300', 21n]); assert.equal(result.rows.length, 21); assert.equal(Object.values(result.rows[0] ?? {})[0], 'page-02301'); assert.equal(result.fullscan, 0); assert.ok(result.steps < 1000);
});
test('catalog_wire_targets_and_conflicts_keep_identity_and_current_generation', async context => {
  const db = await migratedConnection(context); await insertSourceFixture(db); const id = await reading(db, 'highlight', 'quote'); await seed(db, 25); await db.run("update note_pages set updated_at='2026-10-23T23:59:59Z' where id=?1", [id]); const first = await queryFrom(db, query());
  const wire = writeShape(PageCatalogPageSerde.shape, first), items = jsonField(wire, 'items'); assert.ok(Array.isArray(items)); const item = items.find(item => jsonField(item, 'id') === `page:${id}`); assert.ok(item !== undefined);
  const target = jsonField(item, 'target'), owner = jsonField(item, 'owner'); assert.ok(target !== undefined && owner !== undefined); assert.equal(jsonField(target, 'kind'), 'reading'); assert.equal(jsonField(target, 'pageId'), id); assert.equal(jsonField(target, 'noteId'), jsonField(owner, 'id')); assert.equal(jsonField(item, 'document'), undefined);
  await db.run('update note_pages set revision=revision+1 where id=?1', [id]);
  await assert.rejects(queryFrom(db, {...query(), cursor: first.nextCursor}), (cause: unknown) => {assert.ok(cause instanceof NotesError); const error = NotesCommandError.from(cause); assert.equal(error.code, 'revision_conflict'); assert.ok(error.message.includes('note_catalog_changed')); assert.ok(error.currentRevision !== undefined && error.currentRevision > first.revision); return true;});
  assert.throws(() => PageCatalogQuerySerde.decode(new TextEncoder().encode('{"category":"all","view":"recent","documents":"unexpected"}')));
});
