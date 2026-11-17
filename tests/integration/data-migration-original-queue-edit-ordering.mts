// Direct port: queue_edit/tests/ordering.rs. Status remains a non-materializing observation.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {AgentEvent} from '@research-assistant/agent-core/protocol';
import type {EventPayload} from '@research-assistant/agent-core/protocol';
import {JournalCommand} from '../../services/core/src/data-interface/journal.mts';
import {SqliteConversationCatalog} from '../../services/core/src/agent/repository/index.mts';
import {AppStore} from '../../services/core/src/storage/app-store.mts';
import {QueueFixture,committed,changeIntent} from './data-migration-original-queue-edit-fixture.mts';
import {totalChanges} from './data-migration-original-journal-recovery-fixture.mts';
import {value} from './data-migration-original-fixture.mts';
import {acceptPending} from './data-migration-original-queue-ordering-fixture.mts';
async function prefix(f:QueueFixture){const sql=await f.observer();try{return await value(sql,'select materialized_position from data_runtime_state');}finally{await sql.close();}}
test('pure_status_keeps_pending_suffix_and_closed_owner_while_write_orders_after_the_prefix',async()=>{
 const f=await QueueFixture.create(),[queue,proof]=committed(await f.db.editInputQueue(f.intent));await acceptPending(f);const fresh=f.next(1n,{kind:'pause'}),changes=await f.db.raw.run(totalChanges),status=await f.db.inputQueueEditStatus(f.intent);assert.equal(status.kind,'committed');assert.equal(status.queue.equals(queue),true);assert.deepEqual(status.receipt.sqlFence,proof.sqlFence);assert.equal((await f.db.inputQueueEditStatus(fresh)).kind,'unconfirmed');assert.equal(await prefix(f),0);assert.equal(await f.db.raw.run(totalChanges),changes);const [,receipt]=committed(await f.db.editInputQueue(fresh));assert.equal(await prefix(f),1);assert.equal(receipt.sqlFence.position,1n);await f.db.shutdown();assert.equal((await f.db.inputQueueEditStatus(f.intent)).kind,'committed');const closed=await f.db.inputQueueEditStatus(f.next(2n,{kind:'resume'}));assert.equal(closed.kind,'unconfirmed');assert.equal(closed.detail.safeCause,'owner_closed_receipt_unconfirmed');await assert.rejects(f.db.editInputQueue(f.next(2n,{kind:'resume'})));await f.close();
});
test('actual_catalog_delete_returns_deleted_without_fabricated_queue_or_blocking_another_c',async()=>{
 const f=await QueueFixture.create(),[,receipt]=committed(await f.db.editInputQueue(f.intent)),proof=await f.proof(),store=await AppStore.forTestDatabase(f.db,path.join(path.dirname(f.file),'data/objects')),catalog=SqliteConversationCatalog.fromAppStore(store),id=f.intent.conversationId;await catalog.setArchived({operation_id:randomUUID(),id,archived:true,expected_watermark:0n});await catalog.delete({request_id:randomUUID(),conversation_id:id,binding:null,expected_title:'Synthetic queue edit',expected_durable_count:0n,force:false});const status=await f.db.inputQueueEditStatus(f.intent);assert.equal(status.kind,'deleted');assert.deepEqual(status.receipt.sqlFence,receipt.sqlFence);assert.equal(status.detail.sqlFence,'0');assert.equal(status.detail.safeCause,'queue_edit_result_deleted');const next=randomUUID();await f.db.raw.run(sql=>sql.run("insert into agent_conversations(id,title) values(?1,'other')",next));assert.equal(f.intent.edit.kind,'add');const intent=changeIntent(f.intent,{conversationId:next,requestId:randomUUID(),edit:{kind:'add',input:{...f.intent.edit.input,id:randomUUID()}}});assert.equal(committed(await f.db.editInputQueue(intent))[0].revision(),1n);assert.deepEqual(await f.proof(),proof);await f.close();
});
