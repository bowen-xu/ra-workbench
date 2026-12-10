import {assert, test, query, reading, insertSourceFixture, migratedConnection, jsonString} from './helpers.mts';
import type {Connection} from './helpers.mts';
import {queryFrom} from '../../../../src/notes/catalog/index.mts';
import {loadDocumentFrom, saveDocumentFrom} from '../../../../src/notes/document-repository.mts';
import {NotesError} from '../../../../src/notes/error.mts';
async function setText(db: Connection, id: string, value: string): Promise<void> {
  const snapshot = await loadDocumentFrom(db, id), first = snapshot.document.blocks[0]; assert.ok(first);
  await saveDocumentFrom(db, {document: {...snapshot.document, blocks: [{...first, content: {kind: 'inline', items: [{type: 'text', text: value, styles: []}]}}]}, expectedRevision: snapshot.page.revision, saveReason: 'manual'});
}
const search = (db: Connection, text: string) => queryFrom(db, {...query(), search: text});
test('catalog_revision_is_the_same_for_browsing_sorting_and_search', async context => {
  const db = await migratedConnection(context); await insertSourceFixture(db); const id = await reading(db, 'page_note', ''); await setText(db, id, 'native-needle-1737'); const found = await search(db, 'native-needle-1737'); assert.equal(found.items.length, 1);
  const checkpoint = await queryFrom(db, {...query(), limit: 1n}); assert.equal(found.revision, checkpoint.revision, 'a metadata checkpoint must validate the same source generation as search');
  assert.equal((await queryFrom(db, {...query(), sort: {field: 'title', direction: 'ascending'}})).revision, found.revision);
  await setText(db, id, 'native-needle-1737 updated'); const updated = await search(db, 'native-needle-1737'); assert.ok(updated.revision > found.revision); assert.equal((await queryFrom(db, query())).revision, updated.revision);
});
test('persistent_search_handles_unicode_short_terms_cross_block_terms_and_literal_punctuation', async context => {
  const db = await migratedConnection(context); await insertSourceFixture(db); const id = await reading(db, 'page_note', ''); await setText(db, id, 'ABCD核心概念\nİSTANBUL ΟΣ "quoted" 100% literal* plain_name');
  for (const term of ['abcd', 'BCD', '核心', '念', '核心概念', 'İSTANBUL', 'ος', '"quoted"', '100%', 'literal*', 'plain_name', 'ABCD quoted', '概念 İSTANBUL']) {
    const result = await search(db, term); assert.equal(result.items.length, 1, term); assert.equal(result.items[0]?.id, `page:${id}`); assert.ok(result.items[0]?.snippet.includes('ABCD'));
  }
  for (const term of ['ABCD missing', 'literal?', 'quoted OR missing', 'column:ABCD', 'σabc', 'iSTANBUL']) assert.deepEqual((await search(db, term)).items, [], term);
  db.function('ra_note_block_projection_v1', {}, (_kind: unknown, _props: unknown, _content: unknown): string => {throw new Error('InvalidQuery');}); assert.equal((await search(db, 'ABCD')).items.length, 1);
  await db.run('update note_pages set is_favorite=1,revision=revision+1 where id=?1', [id]); assert.equal((await search(db, 'ABCD')).items.length, 1); assert.equal((await queryFrom(db, query())).items.length, 1);
});
test('quote_only_changes_refresh_search_even_when_the_cached_header_is_unchanged', async context => {
  const db = await migratedConnection(context); await insertSourceFixture(db); const id = await reading(db, 'highlight', 'oldquote123'); assert.equal((await search(db, 'oldquote123')).items.length, 1); const title = (await search(db, 'oldquote123')).items[0]?.title;
  await db.run("update reading_note_sources set quote_exact='newquote456' where page_id=?1", [id]); assert.deepEqual((await search(db, 'oldquote123')).items, []);
  const result = await search(db, 'newquote456'); assert.equal(result.items.length, 1); assert.equal(result.items[0]?.title, title); const revision = result.revision;
  await db.run("update reading_note_sources set quote_exact='NEWQUOTE456' where page_id=?1", [id]); assert.ok((await search(db, 'newquote456')).revision > revision, 'a case-only quote edit must invalidate search cursors without reindexing identical tokens');
});
test('search_is_global_across_browse_filters_and_obeys_trash_and_saved_transaction_state', async context => {
  const db = await migratedConnection(context); await insertSourceFixture(db); const id = await reading(db, 'highlight', 'a quote'); await setText(db, id, 'searchable');
  assert.equal((await queryFrom(db, {...query(), category: 'independent', view: 'favorites', search: 'searchable'})).items.length, 1);
  await db.run("update note_pages set status='archived',revision=revision+1 where id=?1", [id]); assert.equal((await search(db, 'searchable')).items.length, 1);
  await db.run("update note_pages set status='trashed',revision=revision+1 where id=?1", [id]); assert.deepEqual((await search(db, 'searchable')).items, []); assert.equal((await queryFrom(db, {...query(), view: 'trash', search: 'searchable'})).items.length, 1);
  await db.exec('BEGIN DEFERRED'); try {await db.run('update note_blocks set content_json=?2 where page_id=?1', [id, jsonString({kind: 'inline', items: [{type: 'text', text: 'replacement', styles: []}]})]);} finally {await db.exec('ROLLBACK');}
  assert.deepEqual((await queryFrom(db, {...query(), view: 'trash', search: 'replacement'})).items, []);
});
test('search_paginates_distinct_pages_and_rejects_changed_generation_or_query_scope', async context => {
  const db = await migratedConnection(context); await insertSourceFixture(db); for (let i = 0; i < 22; i++) {const id = await reading(db, 'page_note', ''); await setText(db, id, 'shared-term shared-term');}
  const first = await search(db, 'shared-term'), cursor = first.nextCursor; assert.equal(first.items.length, 20); assert.ok(cursor !== null);
  const next = await queryFrom(db, {...query(), search: 'shared-term', cursor}); assert.equal(next.items.length, 2); assert.ok(next.items.every(item => !first.items.some(before => before.id === item.id)));
  await assert.rejects(queryFrom(db, {...query(), search: 'other', cursor}), /note_catalog_cursor_scope/u); await db.run("update reading_note_sources set quote_exact='changed without a title change'", []);
  const changed = (error: unknown): boolean => error instanceof NotesError && error.kind === 'CatalogChanged'; await assert.rejects(queryFrom(db, {...query(), search: 'shared-term', cursor}), changed);
  const refreshedCursor = (await search(db, 'shared-term')).nextCursor; assert.ok(refreshedCursor !== null); await db.run('update note_pages set is_favorite=1', []); await assert.rejects(queryFrom(db, {...query(), search: 'shared-term', cursor: refreshedCursor}), changed);
});
test('invalid_index_rows_fail_search_with_a_specific_cause_instead_of_false_empty_results', async context => {
  const db = await migratedConnection(context); await insertSourceFixture(db); const id = await reading(db, 'page_note', ''); await db.run(`update note_blocks set content_json='{"kind":"table"}' where page_id=?1`, [id]);
  await assert.rejects(search(db, 'anything'), (error: unknown) => error instanceof Error && error.message.includes('note_catalog_invalid_text') && !error.message.includes(id)); assert.equal((await queryFrom(db, query())).items.length, 1);
});
test('search_sort_reuses_persisted_keys_and_binds_its_cursor_to_direction', async context => {
  const db = await migratedConnection(context); for (const [id, title] of [['a', '命中2'], ['b', '命中10'], ['c', '命中02']] as const) await db.run("insert into note_pages(id,title,created_at,updated_at)values(?1,?2,'2026-10-23T00:00:00Z','2026-10-23T00:00:00Z')", [id, title]);
  const q = {...query(), search: '命中', sort: {field: 'title', direction: 'descending'}, limit: 1n}, first = await queryFrom(db, q); assert.equal(first.items[0]?.id, 'page:b');
  const second = await queryFrom(db, {...q, cursor: first.nextCursor}); assert.equal(second.items[0]?.id, 'page:a'); assert.equal((await queryFrom(db, {...q, cursor: second.nextCursor})).items[0]?.id, 'page:c');
  await assert.rejects(queryFrom(db, {...q, cursor: second.nextCursor, sort: {field: 'title', direction: 'ascending'}}), /note_catalog_cursor_scope/u);
});
test('nul_in_literal_search_uses_saved_projection_without_truncating_the_query', async context => {
  const db = await migratedConnection(context); await insertSourceFixture(db); const id = await reading(db, 'page_note', ''); await setText(db, id, 'prefix abc\0def suffix'); assert.equal((await search(db, 'abc\0def')).items.length, 1); assert.deepEqual((await search(db, 'abc\0wrong')).items, []);
});
