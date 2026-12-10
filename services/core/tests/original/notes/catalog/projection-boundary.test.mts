import {assert, test, migratedConnection, insertSourceFixture, reading, query, jsonString, jsonParse, text, openDatabase} from './helpers.mts';
import {loadDocumentFrom} from '../../../../src/notes/document-repository.mts';
import {queryFrom} from '../../../../src/notes/catalog/index.mts';
import {registerProjectionFunctions} from '../../../../src/notes/projection-functions.mts';
import {jsonField, readText, type SqlRow} from '../../../../src/notes/sql-values.mts';
test('invalid_blocks_preserve_canonical_content_and_expose_safe_projection_diagnostics', async context => {
  const db = await migratedConnection(context); await insertSourceFixture(db); const id = await reading(db, 'page_note', 'fallback quote'), block = (await loadDocumentFrom(db, id)).document.blocks[0]?.id; assert.ok(block);
  await db.run('delete from note_blocks where page_id=?1 and id<>?2', [id, block]);
  const invalid = jsonString({kind: 'inline', items: [{type: 'text', text: 'private-needle', styles: ['unknown']}]}); await db.run('update note_blocks set content_json=?2 where id=?1', [block, invalid]); await db.run('update note_pages set revision=revision+1 where id=?1', [id]);
  const error = await db.get('select error_code,cause from note_catalog_projection_errors where block_id=?1', [block]) as SqlRow; assert.equal(readText(error, 'error_code'), 'note_catalog_invalid_text'); assert.equal(readText(error, 'cause'), '文本样式无效');
  assert.equal(await db.get('select 1 from note_catalog_blocks where block_id=?1', [block]), undefined); assert.equal(await text(db, 'select content_json from note_blocks where id=?1', [block]), invalid); assert.equal((await queryFrom(db, query())).items[0]?.title, 'fallback quote');
  const valid = jsonString({kind: 'inline', items: [{type: 'text', text: 'corrected', styles: []}]}); await db.run('update note_blocks set content_json=?2 where id=?1', [block, valid]); assert.equal(await db.get('select 1 from note_catalog_projection_errors where block_id=?1', [block]), undefined); assert.equal(await text(db, 'select search_text from note_catalog_blocks where block_id=?1', [block]), 'corrected');
});
test('future_blocks_only_index_the_same_placeholder_as_the_frontend', async context => {
  const db = await migratedConnection(context); await insertSourceFixture(db); const id = await reading(db, 'page_note', ''), block = (await loadDocumentFrom(db, id)).document.blocks[0]?.id; assert.ok(block);
  const raw = jsonString({secret: 'opaque-future-body'}); await db.run("update note_blocks set block_type='future-v2',content_json=?2 where id=?1", [block, raw]); assert.equal(await text(db, 'select search_text from note_catalog_blocks where block_id=?1', [block]), '[不支持的块：future-v2]'); assert.equal(await text(db, 'select content_json from note_blocks where id=?1', [block]), raw);
});
test('projection_function_is_safe_in_untrusted_schema_mode_and_rejects_malformed_json', async context => {
  const db = await openDatabase(); context.after(() => db.close()); await registerProjectionFunctions(db);
  await db.exec("pragma trusted_schema=off; create table input(kind text,props text,content text); create view projection as select ra_note_block_projection_v1(kind,props,content) as value from input; insert into input values('paragraph','{}','invalid-json');");
  const result = jsonParse(await text(db, 'select value from projection')); assert.equal(jsonField(result, 'errorCode'), 'note_catalog_invalid_text'); assert.equal(jsonField(result, 'cause'), '笔记块内容 JSON 无效'); assert.equal(jsonField(result, 'text'), '');
});
