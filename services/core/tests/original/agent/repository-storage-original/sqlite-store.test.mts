// Original sqlite_store_tests.rs and sqlite_store.rs::commit_race_tests.
import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';
import {StoreError,HistoryQuery,LiveConversation} from '@research-assistant/agent-core/conversation';
import {decodeAgentEvent,ConversationProjection} from '@research-assistant/agent-core/protocol';
import {decodeJsonValue,encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {SqliteConversationStore} from '../../../../src/agent/repository/sqlite-store.mts';
import {readHistory,writeBatch,agentEventCodec} from '../../../../src/agent/repository/journal.mts';
import {database,id,lease,shared,stringCodec,kind,count,Notify} from './fixture.mts';
async function setup(){const connection=await database(),owner=shared(connection);return {connection,owner,store:new SqliteConversationStore<string>(owner,'Paper',stringCodec),conversation:id()};}
test('live_owner_uses_lazy_sqlite_storage_and_preserves_committed_prefix',async()=>{
 const {store,conversation}=await setup(),live=await LiveConversation.create(store,lease(conversation)),query=new HistoryQuery(conversation,0n,10);
 await assert.rejects(store.history(query),error=>error instanceof StoreError&&kind('NotFound')(error)&&error.conversation_id===conversation);
 await live.append(['first']);assert.equal(await live.persist(),1n);await live.append(['unsaved']);live.discard();
 const [resumed,page]=await LiveConversation.resume(store,lease(conversation),10);assert.deepEqual(page.items,['first']);await resumed.append(['second']);assert.equal(await resumed.shutdown(),2n);assert.deepEqual((await store.history(query)).items,['first','second']);
});
test('failed_first_commit_does_not_materialize_metadata_and_can_retry',async()=>{
 const {connection,store,conversation}=await setup(),live=await LiveConversation.create(store,lease(conversation));
 await connection.exec("create trigger fail_item before insert on agent_items begin select raise(abort, 'injected'); end;");await live.append(['pending']);await assert.rejects(live.persist(),kind('Unavailable'));
 await assert.rejects(store.history(new HistoryQuery(conversation,0n,10)),error=>error instanceof StoreError&&kind('NotFound')(error)&&error.conversation_id===conversation);await connection.exec('drop trigger fail_item;');assert.equal(await live.persist(),1n);assert.equal(await live.flush(),1n);
});
test('empty_persist_is_durable_and_competing_or_stale_handles_do_not_close_it',async()=>{
 const {store,conversation}=await setup(),oldLease=lease(conversation),old=await LiveConversation.create(store,oldLease);assert.equal(await old.persist(),0n);
 await assert.rejects(LiveConversation.resume(store,lease(conversation),10),kind('WriterConflict'));store.discard(oldLease);const [current,page]=await LiveConversation.resume(store,lease(conversation),10);assert.equal(page.items.length,0);old[Symbol.dispose]();await current.append(['safe']);assert.equal(await current.flush(),1n);
});
test('dropping_queued_flush_or_owner_cancels_before_database_commit',async()=>{
 for(const discardOwner of [false,true]){
  const {connection,owner,store,conversation}=await setup(),live=await LiveConversation.create(store,lease(conversation));await live.append(['must not commit']);
  const guard=await owner.raw.acquire(),controller=new AbortController();let settled=false;
  // Poll once while the real database guard prevents the job winning permission.
  const flush=live.flush(controller.signal);void flush.then(()=>{settled=true;},()=>{settled=true;});await Promise.resolve();assert.equal(settled,false);controller.abort();await assert.rejects(flush,error=>error instanceof DOMException&&error.name==='AbortError');guard.release();
  if(discardOwner)live.discard();
  // Exact original runtime-drop barrier. Its shared producer is a central binding gate.
  await store.drain();assert.equal(await count(connection,'agent_conversations'),0n);if(!discardOwner)live[Symbol.dispose]();
 }
});
test('typed_events_survive_storage_and_rebuild_the_conversation',async()=>{
 const {owner}=await setup(),values=decodeJsonValue(readFileSync(new URL('../history-control-original/fixtures/agent-events-v1.json',import.meta.url)));assert.ok(Array.isArray(values));const events=values.map(value=>decodeAgentEvent(encodeJsonValue(value))),conversation=events[0]!.conversationId();
 const store=new SqliteConversationStore(owner,'Protocol fixture',agentEventCodec),live=await LiveConversation.create(store,lease(conversation));await live.append(events);assert.equal(await live.shutdown(),BigInt(events.length));
 const [resumed,page]=await LiveConversation.resume(store,lease(conversation),100);assert.deepEqual(page.items,events);const projection=new ConversationProjection(conversation);for(const event of page.items)projection.apply(event);assert.equal(projection.turn('00000000-0000-0000-0000-000000000002')!.outcome,'completed');resumed[Symbol.dispose]();
});
test('pending_limit_rejection_does_not_partially_append',async()=>{
 const {store,conversation}=await setup(),live=await LiveConversation.create(store,lease(conversation));await live.append(Array<string>(499).fill('kept'));await assert.rejects(live.append(['no','no']),kind('InvalidBatch'));assert.equal(await live.persist(),499n);
});
test('commit_that_won_before_discard_remains_readable',async()=>{
 const connection=await database(),store=new SqliteConversationStore(shared(connection),'Paper',stringCodec),writer=lease(id());store.reserveWriter(writer);const started=new Notify(),finish=new Notify(),controller=new AbortController();let settled=false;
 const operation=store.run(writer,async db=>{started.notifyOne();await finish.notified();return writeBatch(db,writer.conversation_id,id(),0n,['committed'],'Paper',stringCodec);},controller.signal);void operation.then(()=>{settled=true;},()=>{settled=true;});await Promise.resolve();assert.equal(settled,false);await started.notified();
 // Started commit owns its database guard even after the caller's Future is dropped.
 controller.abort();await assert.rejects(operation,error=>error instanceof DOMException&&error.name==='AbortError');store.discard(writer);finish.notifyOne();await store.drain();assert.deepEqual((await readHistory(connection,new HistoryQuery(writer.conversation_id,0n,10),stringCodec)).items,['committed']);
});
