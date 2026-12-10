import {assert, test, migratedConnection, insertSourceFixture, reading, query, integer, measureWrite, commit, jsonString} from './helpers.mts';
import {loadDocumentFrom, saveDocumentFrom} from '../../../../src/notes/document-repository.mts';
import {queryFrom} from '../../../../src/notes/catalog/index.mts';
test('catalog_rich_text_title_matches_the_existing_frontend_projection', async context => {
  const db = await migratedConnection(context); await insertSourceFixture(db); const id = await reading(db, 'page_note', ''), current = await loadDocumentFrom(db, id);
  const document = {...current.document, blocks: current.document.blocks.map((block, index) => index ? block : {...block, content: {kind: 'inline', items: [{type: 'text', text: '核心', styles: ['bold']}, {type: 'text', text: '概念', styles: []}]}})};
  await saveDocumentFrom(db, {document, expectedRevision: current.page.revision, saveReason: 'manual'});
  assert.equal((await queryFrom(db, query())).items[0]?.title, '核心概念', 'style boundaries cannot insert spaces in the cached display title');
});
test('catalog_metadata_only_update_does_not_revisit_a_large_reading_body', async context => {
  const db = await migratedConnection(context); await insertSourceFixture(db); const id = await reading(db, 'page_note', ''), current = await loadDocumentFrom(db, id);
  const document = {...current.document, blocks: [...current.document.blocks, ...Array.from({length: 1000}, (_, index) => ({id: `canonical-${index}`, type: 'paragraph', props: {}, content: {kind: 'inline', items: [{type: 'text', text: 'unchanged body', styles: []}]}, children: []}))]};
  await saveDocumentFrom(db, {document, expectedRevision: current.page.revision, saveReason: 'manual'});
  assert.ok(await measureWrite(db, 'update note_pages set is_favorite=1,revision=revision+1 where id=?1', [id]) < 5000, 'metadata-only writes must reuse the persisted body-title projection');
});
test('catalog_title_refresh_waits_for_the_canonical_page_revision_boundary', async context => {
  const db = await migratedConnection(context); await insertSourceFixture(db); const id = await reading(db, 'highlight', 'quote'), initial = await integer(db, 'select generation from note_page_catalog_state where id=1');
  await commit(db, async tx => {
    for (let index = 0; index < 1000; index++) await tx.run(`insert into note_blocks(id,scope_kind,page_id,position,block_type,content_json,plain_text,created_at,updated_at) values(?1,'page',?2,?3,'paragraph','{"kind":"none"}','body','now','now')`, [`extra-${index}`, id, BigInt(index + 10)]);
    await tx.run("update note_blocks set plain_text='已保存标题',content_json=?2 where page_id=?1 and position=0", [id, jsonString({kind: 'inline', items: [{type: 'text', text: '已保存标题', styles: []}]})]);
    assert.equal(await integer(tx, 'select generation from note_page_catalog_state where id=1'), initial, 'block writes must not refresh the whole reading tree');
    assert.ok(await measureWrite(tx, 'update note_pages set revision=revision+1 where id=?1', [id]) < 200000, 'title traversal must seek each parent rather than scan the page for each recursive row');
  });
  assert.equal((await queryFrom(db, query())).items[0]?.title, '已保存标题'); assert.ok(await integer(db, 'select generation from note_page_catalog_state where id=1') - initial <= 2n, 'one canonical commit must refresh the title once');
});
