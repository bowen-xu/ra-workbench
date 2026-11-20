import {assert, test, migratedConnection, commit, reading, insertPaperFixture, jsonString, measure} from './helpers.mts';
import type {Connection, JsonValue, SqlRow} from './helpers.mts';
import {NoteSearchQuerySerde} from '../../../../src/notes/model.mts';
import {encodeCanonicalJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {searchFrom, sql} from '../../../../src/notes/catalog/legacy-search.mts';
import {terms} from '../../../../src/notes/catalog/search.mts';
import {projectionRuntimeFor} from '../../../../src/notes/catalog/text-projection.mts';
import type {BindValue} from '@appthreat/sqlite3';
import {indexStateFrom} from '../../../../src/notes/search.mts';
import {readingNoteMetadataFrom} from '../../../../src/notes/reading-note-repository.mts';
const query = (value: JsonValue) => NoteSearchQuerySerde.decode(encodeCanonicalJsonValue(value));
async function seed(db: Connection, count: number): Promise<void> {
  await commit(db, async tx => {for (let index = 0; index < count; index++) {
    const id = `page-${String(index).padStart(4, '0')}`; await tx.run("insert into note_pages(id,title,created_at,updated_at) values(?1,'metadata','2026-10-24T00:00:00Z','2026-10-24T00:00:00Z')", [id]);
    const text = index === 1737 ? 'unique-needle-1737' : 'unrelated text'; await tx.run("insert into note_blocks(id,scope_kind,page_id,block_type,props_json,content_json,plain_text,created_at,updated_at)values(?1,'page',?2,'paragraph','{}',?3,'legacy','now','now')", [`block-${String(index).padStart(4, '0')}`, id, jsonString({kind: 'inline', items: [{type: 'text', text, styles: []}]})]);
  }});
}
test('existing_search_uses_live_shared_projection_without_rebuilding_or_reading_canonical_blocks', async context => {
  const db = await migratedConnection(context); await seed(db, 2400); await db.exec('drop table note_search; alter table note_blocks rename to canonical_blocks_unavailable;'); await db.exec('pragma query_only=on');
  const found = await searchFrom(db, query({search: 'unique-needle-1737', limit: 20n})); assert.equal(found.items.length, 1); assert.equal(found.items[0]?.objectId, 'page-1737'); assert.equal(found.items[0]?.snippet, 'unique-needle-1737'); assert.equal(found.indexState, 'ready'); assert.equal(found.nextCursor, null); assert.equal(await indexStateFrom(db), 'dirty');
});
test('invalid_projection_blocks_search_in_its_status_without_blocking_browse', async context => {
  const db = await migratedConnection(context); await seed(db, 1); await db.run(`update note_blocks set content_json='{"kind":"table"}' where id='block-0000'`, []);
  await assert.rejects(searchFrom(db, query({search: 'anything'})), (error: unknown) => error instanceof Error && error.message.includes('note_catalog_invalid_text') && !error.message.includes('page-0000'));
  assert.equal((await searchFrom(db, query({}))).items.length, 1); assert.deepEqual((await searchFrom(db, query({search: 'anything', status: 'archived'}))).items, []);
});
test('compatibility_search_fts_plan_is_selective_and_returns_only_the_requested_page', async context => {
  const db = await migratedConnection(context); await seed(db, 2400); const input = query({search: 'unique-needle-1737', limit: 20n}); assert.ok(input.search !== null); const inputTerms = terms(input.search, projectionRuntimeFor(db).text), values: BindValue[] = ['active', '', '', 21n, ...inputTerms.map(term => `"${term}"`), ...inputTerms], statement = sql(input, inputTerms, values);
  assert.ok(!statement.includes('content_json')); assert.ok(!statement.includes('from note_blocks')); assert.ok(!statement.includes('note_search')); const result = await measure(db, statement, values); assert.equal(result.rows.length, 1); context.diagnostic(`legacy_shared_search rows=${result.rows.length} fullscan_steps=${result.fullscan} vm_steps=${result.steps}`); assert.ok(result.fullscan < 64, String(result.fullscan)); assert.ok(result.steps < 3000, String(result.steps));
});
test('status_and_metadata_filters_apply_before_the_result_limit', async context => {
  const db = await migratedConnection(context); await seed(db, 40); await db.run("update note_pages set status='archived' where id<'page-0030'", []); await db.run("insert into tags(id,name) values('tag','tag')", []); await db.run("insert into note_page_tags(page_id,tag_id) values('page-0037','tag')", []); await db.run("insert into research_projects(id,title,summary,created_at) values('project','project','','now')", []); await db.run("insert into project_note_pages(project_id,page_id,added_at) values('project','page-0037','now')", []);
  const found = await searchFrom(db, query({tagId: 'tag', projectId: 'project', limit: 1n, paperId: 'ignored-for-ordinary'})); assert.equal(found.items.length, 1); assert.equal(found.items[0]?.objectId, 'page-0037'); assert.equal(found.nextCursor, null); assert.deepEqual((await searchFrom(db, query({projectId: 'missing', tagId: 'tag'}))).items, []);
  const first = await searchFrom(db, query({limit: 2n})); assert.equal(first.items[0]?.objectId, 'page-0030'); assert.equal(first.items.length, 2); const second = await searchFrom(db, query({limit: 20n, cursor: first.nextCursor})); assert.equal(second.items.length, 8); assert.equal(second.items[0]?.objectId, 'page-0032'); assert.equal(second.nextCursor, null); assert.deepEqual((await searchFrom(db, query({objectKinds: []}))).items, []);
});
test('reading_filters_and_source_metadata_do_not_hydrate_document_bodies', async context => {
  const db = await migratedConnection(context); await insertPaperFixture(db); const page = await reading(db, 'highlight', 'shared-quote'); await db.run('update note_pages set is_favorite=1 where id=?1', [page]); const expected = (await readingNoteMetadataFrom(db, page)).source; await db.exec('alter table note_blocks rename to canonical_blocks_unavailable;');
  const found = await searchFrom(db, query({search: 'shared-quote', objectKinds: ['reading_note'], paperId: 'paper-1', noteType: 'highlight', sourceState: expected.state, isFavorite: true, limit: 1n})); assert.equal(found.items.length, 1); assert.deepEqual(found.items[0]?.source, expected); assert.deepEqual((await searchFrom(db, query({objectKinds: ['reading_note'], paperId: 'another'}))).items, []);
  await db.run("update bibliographic_items set trashed_at='now' where id='paper-1'", []); const trashed = await searchFrom(db, query({objectKinds: ['reading_note'], sourceState: 'paper_in_trash'})); assert.equal(trashed.items.length, 1); assert.equal(trashed.items[0]?.source?.state, 'paper_in_trash');
});
test('canonical_updates_and_rollbacks_maintain_the_same_search_projection_without_a_rebuild', async context => {
  const db = await migratedConnection(context); await seed(db, 2); const content = jsonString({kind: 'inline', items: [{type: 'text', text: 'new-shared-search-term', styles: []}]}), input = () => query({search: 'new-shared-search-term'});
  await db.exec('BEGIN DEFERRED'); try {await db.run("update note_blocks set content_json=?1 where id='block-0000'", [content]);} finally {await db.exec('ROLLBACK');} assert.deepEqual((await searchFrom(db, input())).items, []);
  await db.run("update note_blocks set content_json=?1 where id='block-0000'", [content]); const before = await db.get("select p.revision,b.content_json from note_pages p join note_blocks b on b.page_id=p.id where b.id='block-0000'", []) as SqlRow; assert.equal((await searchFrom(db, input())).items.length, 1); const after = await db.get("select p.revision,b.content_json from note_pages p join note_blocks b on b.page_id=p.id where b.id='block-0000'", []) as SqlRow; assert.deepEqual(after, before, 'a search cannot author or save the note');
});
