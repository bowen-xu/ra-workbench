// Both original index_documents.rs inline tests. No SQL executes while porting.
import assert from'node:assert/strict';
import{test}from'node:test';
import{openDatabase,count,documentValue}from'./document-save-fixture.mts';
import{indexDocumentsFrom}from'../../../src/notes/index-documents.mts';
import{loadDocumentValue}from'../../../src/notes/document-repository.mts';
import{NotesError}from'../../../src/notes/error.mts';
test('index_documents_reuse_the_document_loader_without_related_tables_or_writes',async t=>{
  const connection=await openDatabase();t.after(async()=>{if(connection.open)await connection.close();});
  await connection.exec(`create table note_pages(id text primary key, revision integer, schema_version integer, title text, document_title text);
             create table note_blocks(id text, page_id text, scope_kind text, status text, parent_block_id text, position integer, block_type text, props_json text, content_json text);
             insert into note_pages values('first',7,1,'First',null),('second',8,1,'Second',null);
             insert into note_blocks values
              ('child','first','page','active','parent',0,'formula','{}','{"kind":"formula","source":"E=mc^2"}'),
              ('parent','first','page','active',null,0,'paragraph','{}','{"kind":"inline","items":[{"type":"text","text":"Synthetic","styles":[]}]}'),
              ('other','second','page','active',null,0,'paragraph','{}','{"kind":"inline","items":[]}');`);
  const before=await count(connection,'select total_changes()'),result=await indexDocumentsFrom(connection,['first','first']);assert.equal(result.length,1);
  assert.equal(result[0]!.pageId,'first');assert.equal(result[0]!.revision,7n);assert.deepEqual(documentValue(result[0]!.document),documentValue(await loadDocumentValue(connection,'first')));
  assert.equal(await count(connection,'select total_changes()'),before);
});
test('index_document_limits_apply_before_any_database_query',async t=>{
  const connection=await openDatabase();t.after(async()=>{if(connection.open)await connection.close();});assert.deepEqual(await indexDocumentsFrom(connection,[]),[]);
  await assert.rejects(indexDocumentsFrom(connection,Array(21).fill('id')),cause=>cause instanceof NotesError&&cause.kind==='InvalidInput'&&cause.message.includes('notes_index_documents_limit'));
});
