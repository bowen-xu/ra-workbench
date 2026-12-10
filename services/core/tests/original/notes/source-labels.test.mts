// Both original source_labels.rs inline test bodies, source-only c54f796 port.
import assert from'node:assert/strict';
import{test}from'node:test';
import{openDatabase}from'./document-save-fixture.mts';
import{sourceLabelsFrom}from'../../../src/notes/source-labels.mts';
import{NotesError}from'../../../src/notes/error.mts';
test('source_labels_project_only_selected_snapshots_without_other_tables',async t=>{
  const connection=await openDatabase();t.after(async()=>{if(connection.open)await connection.close();});
  await connection.exec(`create table note_links(source_page_id text, target_kind text, target_snapshot_json text, created_at text);
             insert into note_links values
             ('first','source_item','{"labelSnapshot":"Later"}','02'),
             ('first','workspace','{"labelSnapshot":"Earlier"}','01'),
             ('first','note_page','{"labelSnapshot":"Ignored"}','00'),
             ('second','source_item','{"labelSnapshot":"Unselected"}','00'),
             ('first','source_item','{"labelSnapshot":""}','03'),
             ('first','source_item','{"labelSnapshot":42}','04'),
             ('empty','source_item','{}','00');`);
  const result=await sourceLabelsFrom(connection,['missing','first','first','empty']);
  assert.deepEqual(result,[{pageId:'first',label:'Earlier · Later'}]);assert.deepEqual(await sourceLabelsFrom(connection,["first' OR 1=1 --"]),[]);
});
test('source_labels_enforce_the_batch_bound_before_database_access',async t=>{
  const connection=await openDatabase();t.after(async()=>{if(connection.open)await connection.close();});assert.deepEqual(await sourceLabelsFrom(connection,[]),[]);
  await assert.rejects(sourceLabelsFrom(connection,Array(501).fill('id')),cause=>cause instanceof NotesError&&cause.kind==='InvalidInput'&&cause.message.includes('note_source_labels_limit'));
});
