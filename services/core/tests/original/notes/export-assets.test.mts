// All four original export_assets.rs inline cases and its real fixture.
import assert from'node:assert/strict';
import{test,type TestContext}from'node:test';
import{mkdtemp,mkdir,writeFile,rm}from'node:fs/promises';
import{tmpdir}from'node:os';
import{join}from'node:path';
import{AppStore}from'../../../src/storage/app-store.mts';
import{readExportAsset,NoteExportAssetReader}from'../../../src/notes/export-assets.mts';
import{openDatabase,count}from'./document-save-fixture.mts';
async function fixture(context:TestContext){
  const root=await mkdtemp(join(tmpdir(),'original-note-export-')),directory=join(root,'objects');await mkdir(directory);await writeFile(join(directory,'image.png'),Buffer.from('existing asset bytes'));
  const connection=await openDatabase();await connection.exec('create table content_objects (sha256 text primary key, relative_path text not null, mime_type text not null);');const id='a'.repeat(64);
  await connection.run("insert into content_objects (sha256, relative_path, mime_type) values (?1, 'image.png', 'image/png')",[id]);
  const store=await AppStore.forTest(connection,directory);context.after(async()=>{if(connection.open)await connection.close();await rm(root,{recursive:true,force:true});});return{root,store,connection,id};
}
test('reads_the_existing_object_and_mime_without_changing_metadata',async t=>{
  const{store,connection,id}=await fixture(t),before=await count(connection,'select total_changes()'),asset=await readExportAsset(store,id);
  assert.deepEqual(Buffer.from(asset.bytes),Buffer.from('existing asset bytes'));assert.equal(asset.mimeType,'image/png');assert.equal(await count(connection,'select total_changes()'),before);
});
test('invalid_and_missing_assets_preserve_export_diagnostics',async t=>{
  const{store}=await fixture(t);await assert.rejects(readExportAsset(store,'../image.png'),cause=>cause instanceof Error&&cause.message==='NOTE_EXPORT_ASSET_READ：笔记输入无效：附件 ID 无效');
  await assert.rejects(readExportAsset(store,'b'.repeat(64)),cause=>cause instanceof Error&&cause.message==='NOTE_EXPORT_ASSET_READ：找不到笔记对象');
});
test('rejects_objects_outside_the_content_store',async t=>{
  const{root,store,connection,id}=await fixture(t);await writeFile(join(root,'outside.png'),Buffer.from('private'));
  await connection.run("update content_objects set relative_path='../outside.png' where sha256=?1",[id]);
  await assert.rejects(readExportAsset(store,id),cause=>cause instanceof Error&&cause.message==='NOTE_EXPORT_ASSET_READ：笔记输入无效：附件路径不属于对象存储');
});
test('consumer_clones_share_the_existing_store_and_retain_it_for_background_reads',async t=>{
  const f=await fixture(t);let store:AppStore|undefined=f.store,reader:NoteExportAssetReader|undefined=NoteExportAssetReader.forStore(store);const background=reader.clone();
  await f.connection.run("update content_objects set mime_type='image/jpeg' where sha256=?1",[f.id]);store=undefined;reader=undefined;
  const asset=await background.readExportAsset(f.id);assert.equal(asset.mimeType,'image/jpeg');assert.deepEqual(Buffer.from(asset.bytes),Buffer.from('existing asset bytes'));
});
