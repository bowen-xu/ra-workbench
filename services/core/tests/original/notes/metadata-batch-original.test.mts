/** All six original metadata_batch.rs tests, c54f796. Source transfer only. */
import assert from'node:assert/strict';import test from'node:test';
import{decodeJsonValue}from'@research-assistant/workbench-backend-sdk/json-wire';
import{applyFrom,BatchReceiptSerde}from'../../../src/notes/metadata-batch.mts';import{pageFrom}from'../../../src/notes/page-repository.mts';import{NotesError}from'../../../src/notes/error.mts';import{deferredTransaction}from'../../../src/notes/transaction.mts';
import{migratedConnection,openDatabase,seed,request,row,integer,text,temporaryFilename,migrateThrough,backfillMigrationChecksums,migrate}from'./metadata-batch-original-fixture.mts';
test('batch_updates_500_metadata_rows_and_replays_receipt_without_reading_bodies',async t=>{
 const db=await migratedConnection(t);await deferredTransaction(db,async tx=>{
  for(let i=0;i<500;i++)await seed(tx,`page-${i}`,null);
  await tx.exec("insert into note_blocks(id,scope_kind,page_id,position,block_type,props_json,content_json,plain_text,schema_version,revision,status,is_favorite,created_at,updated_at)\n          values('sentinel','page','page-0',0,'paragraph','{}','{\"sentinel\":\"intentionally not a document body\"}','Retained body',1,0,'active',0,'old','old')");
  await tx.exec("insert into agent_note_patch_candidates(conversation_id,page_id,proposal_id,generation,baseline_json,candidate_json,state) values('conversation','page-0','pending',1,'{}','{\"retained\":true}','pending')");
 });
 const ids=Array.from({length:500},(_,i)=>`page-${i}`),pairs=ids.map(id=>[id,0n]as const),receipt=await applyFrom(db,request('first',pairs));assert.equal(receipt.succeededIds.length,500);assert.equal(receipt.pages.length,500);assert.equal(receipt.bodyChangedIds.length,0);
 const replay=await applyFrom(db,request('first',pairs));assert.deepEqual(decodeJsonValue(BatchReceiptSerde.encode(receipt)),decodeJsonValue(BatchReceiptSerde.encode(replay)));assert.equal(await integer(db,"select revision from note_pages where id='page-0'"),1n);assert.equal(await text(db,"select plain_text from note_blocks where id='sentinel'"),'Retained body');assert.deepEqual(await row(db,"select candidate_json,state from agent_note_patch_candidates where proposal_id='pending'"),['{"retained":true}','pending']);
 const different={...request('first',pairs),action:'archive'};await assert.rejects(applyFrom(db,different),(cause:unknown)=>cause instanceof NotesError&&cause.kind==='InvalidInput');
});
test('overlapping_ownership_conflicts_cannot_be_bypassed_through_ancestor',async t=>{
 const db=await migratedConnection(t);await seed(db,'parent',null);await seed(db,'child','parent');await seed(db,'independent',null);const receipt=await applyFrom(db,request('group',[['parent',0n],['child',99n],['independent',0n]]));assert.deepEqual(receipt.succeededIds,['independent']);assert.equal(receipt.failures.length,2);assert.equal((await pageFrom(db,'parent')).status,'active');assert.equal((await pageFrom(db,'child')).status,'active');
});
test('database_failure_rolls_back_the_entire_valid_set_and_receipt',async t=>{
 const db=await migratedConnection(t);await seed(db,'a',null);await seed(db,'b',null);await db.exec("create trigger fixture_failure before update on note_pages when new.id='b' begin select raise(abort,'fixture disk failure'); end;");await assert.rejects(applyFrom(db,request('failure',[['a',0n],['b',0n]])));assert.equal((await pageFrom(db,'a')).status,'active');assert.equal(await integer(db,'select count(*) from note_metadata_batch_receipts'),0n);
});
test('favorites_preserve_edit_time_and_lifecycle_uses_the_same_batch',async t=>{
 const db=await migratedConnection(t);await seed(db,'a',null);await seed(db,'b',null);const favorite={...request('favorite',[['a',0n],['b',0n]]),action:'favorite'};assert.deepEqual((await applyFrom(db,favorite)).favoritePageIds,['b','a']);assert.equal((await pageFrom(db,'a')).updatedAt,'old');
 await applyFrom(db,{...request('archive',[['a',1n]]),action:'archive'});assert.equal((await pageFrom(db,'a')).status,'archived');await applyFrom(db,{...request('restore',[['a',2n]]),action:'restore'});const receipt=await applyFrom(db,{...request('unfavorite',[['b',1n]]),action:'unfavorite'});assert.deepEqual(receipt.favoritePageIds,['a']);assert.equal((await pageFrom(db,'a')).status,'active');assert.equal((await pageFrom(db,'b')).isFavorite,false);
});
test('overlapping_legacy_descendants_advance_once_and_restore_the_owner_block',async t=>{
 const db=await migratedConnection(t);await seed(db,'parent',null);await seed(db,'child','parent');await seed(db,'linked-independent',null);const receipt=await applyFrom(db,request('trash-tree',[['parent',0n],['child',0n]]));assert.deepEqual(receipt.bodyChangedIds,['parent']);assert.equal((await pageFrom(db,'parent')).revision,1n);assert.equal((await pageFrom(db,'child')).revision,1n);assert.equal((await pageFrom(db,'linked-independent')).status,'active');
 await applyFrom(db,{...request('restore-tree',[['parent',1n],['child',1n]]),action:'restore'});assert.equal((await pageFrom(db,'parent')).revision,2n);assert.equal((await pageFrom(db,'child')).revision,2n);assert.equal(await integer(db,"select count(*) from note_blocks where page_id='parent' and block_type='childPage' and status='active'"),1n);
});
test('upgrades_deployed_191_and_reopens_with_metadata_receipt_and_body_preserved',async t=>{
 const filename=await temporaryFilename(t);let db=await openDatabase(filename);t.after(async()=>{if(db.open)await db.close();});await migrateThrough(db,191);await backfillMigrationChecksums(db);await seed(db,'retained',null);
 await db.exec("insert into note_blocks(id,scope_kind,page_id,position,block_type,props_json,content_json,plain_text,schema_version,revision,status,is_favorite,created_at,updated_at)\n          values('retained-body','page','retained',0,'paragraph','{}','[]','Upgrade body',1,0,'active',0,'old','old')");await migrate(db);const first=await applyFrom(db,request('reopen',[['retained',0n]]));await db.close();db=await openDatabase(filename);await migrate(db);const second=await applyFrom(db,request('reopen',[['retained',0n]]));assert.deepEqual(decodeJsonValue(BatchReceiptSerde.encode(first)),decodeJsonValue(BatchReceiptSerde.encode(second)));assert.equal((await pageFrom(db,'retained')).revision,1n);assert.equal(await text(db,"select plain_text from note_blocks where id='retained-body'"),'Upgrade body');
});
