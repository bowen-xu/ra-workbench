import {join} from 'node:path';
import {testRepositoryRoot} from '../../../../src/runtime/test-repository.mts';
import {readFile} from 'node:fs/promises';
import {assert, test, migratedConnection, insertSourceFixture, reading, jsonParse, jsonString, text, integer, commit, fileDatabase, migrateThrough, migrate} from './helpers.mts';
import type {Connection} from './helpers.mts';
import type {NoteDocument, NoteDocumentBlock} from '../../../../src/notes/model.mts';
import {NoteDocumentSerde} from '../../../../src/notes/model.mts';
import {encodeCanonicalJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {jsonField, readText, type SqlRow} from '../../../../src/notes/sql-values.mts';
import {loadDocumentFrom, saveDocumentFrom} from '../../../../src/notes/document-repository.mts';
async function save(db: Connection, id: string, document: NoteDocument): Promise<void> {const current = await loadDocumentFrom(db, id); await saveDocumentFrom(db, {document: {...document, pageId: id}, expectedRevision: current.page.revision, saveReason: 'manual'});}
const bodyCount = (db: Connection, term: string) => integer(db, 'select count(*) from note_catalog_block_search where note_catalog_block_search match ?1', [`"${term}"`]);
async function assertIntegrity(db: Connection): Promise<void> {for (const table of ['note_catalog_block_search', 'note_catalog_metadata_search']) await db.run(`insert into ${table}(${table},rank) values('integrity-check',1)`, []); assert.deepEqual(await db.all('pragma foreign_key_check'), []);}
test('catalog_text_uses_the_shared_frontend_semantic_fixtures', async context => {
  const fixtures = jsonParse(await readFile(join(testRepositoryRoot(), 'tests/contracts/note-catalog-text.json'), 'utf8')); assert.ok(Array.isArray(fixtures)); const db = await migratedConnection(context); await insertSourceFixture(db);
  for (const fixture of fixtures) {
    const quote = jsonField(fixture, 'quote'), value = jsonField(fixture, 'document'); assert.ok(typeof quote === 'string' && value !== undefined);
    const id = await reading(db, 'page_note', quote), document = NoteDocumentSerde.decode(encodeCanonicalJsonValue(value)); await save(db, id, document);
    const texts = new Map((await db.all('select block_id,search_text from note_catalog_blocks where page_id=?1', [id]) as SqlRow[]).map(row => [readText(row, 'block_id'), readText(row, 'search_text')]));
    const lines: string[] = []; const visit = (blocks: readonly NoteDocumentBlock[]): void => {for (const block of blocks) {const value = texts.get(block.id); assert.ok(value !== undefined); if (value !== '') lines.push(value); visit(block.children);}}; visit(document.blocks);
    assert.equal(lines.join('\n'), jsonField(fixture, 'expectedText'), String(jsonField(fixture, 'name'))); assert.equal(await text(db, 'select title from note_page_catalog where id=?1', [id]), jsonField(fixture, 'expectedTitle'), String(jsonField(fixture, 'name')));
  }
  await assertIntegrity(db);
});
test('catalog_text_and_fts_follow_saved_changes_rollbacks_and_deletion', async context => {
  const db = await migratedConnection(context); await insertSourceFixture(db); const id = await reading(db, 'page_note', ''), current = (await loadDocumentFrom(db, id)).document, first = current.blocks[0]; assert.ok(first);
  const changed = (value: string): NoteDocument => ({...current, blocks: current.blocks.map((block, index) => index ? block : {...block, content: {kind: 'inline', items: [{type: 'text', text: value, styles: []}]}})});
  await save(db, id, changed('needle123')); assert.equal(await bodyCount(db, 'needle123'), 1n);
  await db.exec('BEGIN DEFERRED'); try {await db.run('update note_blocks set content_json=?2 where page_id=?1 and position=0', [id, jsonString({kind: 'inline', items: [{type: 'text', text: 'rollback456', styles: []}]})]); await db.run('update note_pages set revision=revision+1 where id=?1', [id]); assert.equal(await bodyCount(db, 'rollback456'), 1n);} finally {await db.exec('ROLLBACK');}
  assert.equal(await bodyCount(db, 'rollback456'), 0n); assert.equal(await bodyCount(db, 'needle123'), 1n); await save(db, id, changed('changed789')); assert.equal(await bodyCount(db, 'needle123'), 0n); assert.equal(await bodyCount(db, 'changed789'), 1n);
  await db.run('update note_pages set is_favorite=1,revision=revision+1 where id=?1', [id]); assert.equal(await bodyCount(db, 'changed789'), 1n); await assertIntegrity(db); await db.run('delete from note_pages where id=?1', [id]); assert.equal(await bodyCount(db, 'changed789'), 0n); await assertIntegrity(db);
});
test('catalog_upgrade_195_reconciles_rich_titles_and_preserves_authoritative_json', async context => {
  const file = await fileDatabase(context, 'note-catalog-rich-upgrade-'); let db = file.db; await migrateThrough(db, 195); await insertSourceFixture(db); const id = await reading(db, 'page_note', ''), first = (await loadDocumentFrom(db, id)).document.blocks[0]; assert.ok(first);
  const content = {kind: 'inline', items: [{type: 'text', text: '核心', styles: ['bold']}, {type: 'text', text: '概念', styles: []}]};
  await commit(db, async tx => {await tx.run("update note_blocks set content_json=?2,plain_text='核心 概念',revision=revision+1 where id=?1", [first.id, jsonString(content)]); await tx.run('update note_pages set revision=revision+1 where id=?1', [id]);});
  const before = await loadDocumentFrom(db, id); assert.equal(await text(db, 'select title from note_page_catalog where id=?1', [id]), '核心 概念'); await migrate(db); assert.deepEqual(await loadDocumentFrom(db, id), before); assert.equal(await text(db, 'select title from note_page_catalog where id=?1', [id]), '核心概念'); await assertIntegrity(db);
  db = await file.reopen(); await migrate(db); assert.deepEqual(await loadDocumentFrom(db, id), before); await assertIntegrity(db);
});
