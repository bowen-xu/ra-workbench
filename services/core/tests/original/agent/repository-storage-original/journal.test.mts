// c54f796 repository/tests.rs: all six original tests and SQL failure trigger.
import test from 'node:test';import assert from 'node:assert/strict';import {openFixtureConnection} from '../sqlite-fixture-owner.mts';import {join} from 'node:path';
import {HistoryQuery} from '@research-assistant/agent-core/conversation';
import {createConversation,appendBatch,readHistory} from '../../../../src/agent/repository/journal.mts';
import {database,id,stringCodec,temporary,migrateThrough,kind,count} from './fixture.mts';
import type {Connection} from '../../../../src/storage/connection.mts';
const history=async(db:Connection,conversation:ReturnType<typeof id>)=>(await readHistory(db,new HistoryQuery(conversation,0n,500),stringCodec)).items;
test('journal_survives_close_and_reopens_without_codex_files',async t=>{
 const path=join(temporary(t),'research.sqlite3'),conversation=id(),batch=id();let db=await openFixtureConnection(path);await migrateThrough(db,67);
 await createConversation(db,conversation,'Paper');await appendBatch(db,conversation,batch,0n,['first','second'],stringCodec);await db.close();
 db=await openFixtureConnection(path);try{await db.exec('pragma foreign_keys=on');assert.deepEqual(await history(db,conversation),['first','second']);assert.equal(await appendBatch(db,conversation,batch,0n,['first','second'],stringCodec),2n);assert.equal((await history(db,conversation)).length,2);}finally{await db.close();}
});
test('partial_insert_failure_rolls_back_items_batch_and_watermark',async()=>{
 const db=await database(),conversation=id(),batch=id();try{await createConversation(db,conversation,'Paper');
 await db.exec("create trigger fail_second before insert on agent_items when new.ordinal = 1\n         begin select raise(abort, 'injected write failure'); end;");
 await assert.rejects(appendBatch(db,conversation,batch,0n,['a','b'],stringCodec),kind('Unavailable'));assert.deepEqual(await history(db,conversation),[]);assert.equal(await count(db,'agent_journal_batches'),0n);
 await db.exec('drop trigger fail_second');assert.equal(await appendBatch(db,conversation,batch,0n,['a','b'],stringCodec),2n);}finally{await db.close();}
});
test('retries_are_idempotent_and_stale_writers_cannot_append',async()=>{
 const db=await database(),conversation=id(),batch=id();try{await createConversation(db,conversation,'Paper');await appendBatch(db,conversation,batch,0n,['a'],stringCodec);await appendBatch(db,conversation,id(),1n,['b'],stringCodec);
 assert.equal(await appendBatch(db,conversation,batch,0n,['a'],stringCodec),1n);await assert.rejects(appendBatch(db,conversation,batch,0n,['changed'],stringCodec),kind('BatchConflict'));await assert.rejects(appendBatch(db,conversation,id(),0n,['stale'],stringCodec),kind('RevisionConflict'));assert.deepEqual(await history(db,conversation),['a','b']);}finally{await db.close();}
});
test('pagination_is_bounded_and_conversations_are_isolated',async()=>{
 const db=await database(),first=id(),second=id();try{await createConversation(db,first,'One');await createConversation(db,second,'Two');await appendBatch(db,first,id(),0n,['a','b','c'],stringCodec);await appendBatch(db,second,id(),0n,['other'],stringCodec);
 const page=await readHistory(db,new HistoryQuery(first,1n,1),stringCodec);assert.deepEqual(page.items,['b']);assert.equal(page.next_offset,2n);assert.equal(page.durable_count,3n);assert.deepEqual(await history(db,second),['other']);assert.deepEqual((await readHistory(db,new HistoryQuery(first,99n,1),stringCodec)).items,[]);}finally{await db.close();}
});
test('missing_item_and_invalid_payload_are_not_silently_skipped',async()=>{
 const db=await database(),conversation=id();try{await createConversation(db,conversation,'Paper');await appendBatch(db,conversation,id(),0n,['a','b'],stringCodec);await db.run("update agent_items set payload_json='123' where conversation_id=?1 and ordinal=0",[conversation]);
 await assert.rejects(readHistory(db,new HistoryQuery(conversation,0n,10),stringCodec),kind('Corrupt'));await db.run('delete from agent_items where conversation_id=?1 and ordinal=0',[conversation]);await assert.rejects(readHistory(db,new HistoryQuery(conversation,0n,10),stringCodec),kind('Corrupt'));}finally{await db.close();}
});
test('validates_input_and_preserves_existing_conversation',async()=>{
 const db=await database(),conversation=id();try{await assert.rejects(createConversation(db,conversation,'  '),kind('InvalidInput'));await createConversation(db,conversation,'Original');await assert.rejects(createConversation(db,conversation,'Replacement'),kind('AlreadyExists'));
 await assert.rejects(appendBatch(db,conversation,id(),0n,[],stringCodec),kind('InvalidInput'));await assert.rejects(appendBatch(db,id(),id(),0n,['missing'],stringCodec),kind('NotFound'));await assert.rejects(appendBatch(db,conversation,id(),0xffffffffffffffffn,['overflow'],stringCodec),kind('InvalidInput'));assert.equal((await db.get('select title from agent_conversations where id=?1',[conversation]))!.title,'Original');}finally{await db.close();}
});
