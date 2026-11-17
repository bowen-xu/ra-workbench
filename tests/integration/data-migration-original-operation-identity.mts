// Direct port: core/data_interface/operation_identity_tests.rs.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {mkdir,mkdtemp} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import sqlite3 from '@appthreat/sqlite3';
import {AgentEvent} from '@research-assistant/agent-core/protocol';
import {register,journalOperationId} from '../../services/core/src/data-interface/operation-identity.mts';
import {Database} from '../../services/core/src/data-interface/database.mts';
import {JournalCommand} from '../../services/core/src/data-interface/journal/command.mts';
import {SqliteLog} from '../../packages/data-runtime/src/sqlite-log.mts';
import {migrate} from '../../services/core/src/storage/testing-migrations.mts';
import type {Connection} from '../../services/core/src/storage/connection.mts';
async function fn(db: Connection,conversation: string,batch: string){return (await db.get('select data_journal_operation_id(?1,?2) as value',conversation,batch))?.value;}
async function sqlReceipt(db: Connection,operation: string){return db.run("insert into data_sql_operation_receipts values(?1,?2,'identity.fixture',1,?3,0,'null')",operation,randomUUID(),Buffer.alloc(32,7));}
test('pure_uuid_function_is_registered_per_connection_and_preserves_parse_compatibility',async()=>{
 const first=await sqlite3.open(':memory:');const second=await sqlite3.open(':memory:');const conversation=randomUUID();const batch=randomUUID();await assert.rejects(fn(first,conversation,batch));register(first);const expected=journalOperationId(conversation,batch);
 for(const [c,b] of [[conversation,batch],[conversation.toUpperCase(),batch.replaceAll('-','')],['urn:uuid:'+conversation,'{'+batch+'}']])assert.equal(await fn(first,c,b),expected);
 await assert.rejects(fn(second,conversation,batch));register(second);assert.equal(await fn(second,conversation,batch),expected);const flags=Number((await first.get("select flags from pragma_function_list where name='data_journal_operation_id' and narg=2"))?.flags);assert.notEqual(flags&0x800,0);assert.notEqual(flags&0x200000,0);assert.equal(flags&0x80000,0);await first.close();await second.close();
});
test('invalid_uuid_inputs_fail_without_disclosing_values',async()=>{
 const db=await sqlite3.open(':memory:');register(db);const valid=randomUUID();const secretFixture='synthetic-invalid-private-identity';
 for(const invalid of [secretFixture,'','00000000-0000-0000-0000-000000000000'])for(const [c,b] of [[invalid,valid],[valid,invalid]])await assert.rejects(fn(db,c,b),error=>String(error).includes('DATA_JOURNAL_IDENTITY_INVALID')&&!String(error).includes(secretFixture));
 for(const sql of ['select data_journal_operation_id(null,?1)','select data_journal_operation_id(42,?1)',"select data_journal_operation_id(x'ff',?1)"])await assert.rejects(db.get(sql,valid),/DATA_JOURNAL_IDENTITY_INVALID/);await db.close();
});
test('trusted_schema_off_keeps_identity_triggers_atomic_and_tombstones_survive_delete',async()=>{
 const db=await sqlite3.open(':memory:');await migrate(db);await db.exec('pragma trusted_schema=off');const c=randomUUID();const b=randomUUID();const operation=journalOperationId(c,b);
 await db.run("insert into agent_conversations(id,title) values(?1,'identity')",c);await db.run("insert into agent_journal_batches values(?1,?2,0,1,'legacy-hash')",c,b);assert.equal((await db.get('select operation_id from data_journal_operation_ids'))?.operation_id,operation);await assert.rejects(sqlReceipt(db,operation));
 await db.run('delete from agent_conversations where id=?1',c);assert.equal((await db.get('select count(*) as count from agent_journal_batches'))?.count,0);assert.equal((await db.get('select count(*) as count from data_journal_operation_ids'))?.count,1);await assert.rejects(sqlReceipt(db,operation));
 await db.run("insert into agent_conversations(id,title) values(?1,'restored')",c);await db.run("insert into agent_journal_batches values(?1,?2,0,1,'legacy-hash')",c,b);assert.equal((await db.get('select count(*) as count from data_journal_operation_ids'))?.count,1);assert.equal((await db.get("select count(*) as count from pragma_foreign_key_list('data_journal_operation_ids')"))?.count,0);await db.close();
});
function event(conversationId: string,request: string,seq: bigint){return AgentEvent.new(conversationId,seq,seq,request,{type:'itemAccepted',turnId:randomUUID(),itemId:randomUUID(),kind:'assistantMessage',text:'identity fixture',phase:null,source:null});}
test('sql_collision_rejects_before_log_accept_but_raw_batch_and_request_are_separate_domains',async()=>{
 const root=fileURLToPath(new URL('../../.tmp/stages-3/original-identity/',import.meta.url));await mkdir(root,{recursive:true});const dir=await mkdtemp(path.join(root,'case-'));const sql=await sqlite3.open(path.join(dir,'fixture.sqlite3'));await migrate(sql);const logPath=path.join(dir,'data-log.sqlite');const db=await Database.open(sql,logPath);
 const initial=await db.lock();const epoch=(await initial.raw.get('select epoch from data_runtime_state'))?.epoch;await initial.close();const rejectedConversation=randomUUID();const rejectedBatch=randomUUID();const request=randomUUID();
 await db.withGuard(async guard=>sqlReceipt(guard.raw,journalOperationId(rejectedConversation,rejectedBatch)));
 await assert.rejects(db.write(JournalCommand.new(rejectedConversation,rejectedBatch,0n,[event(rejectedConversation,request,1n)],'rejected',1n),{}));const batch=randomUUID();await db.withGuard(async guard=>{await sqlReceipt(guard.raw,batch);await sqlReceipt(guard.raw,request);});
 for(let position=1n;position<=2n;position++){const conversation=randomUUID();const receipt=await db.write(JournalCommand.new(conversation,batch,0n,[event(conversation,request,1n)],'accepted',1n),{});assert.equal(receipt.position,position);assert.equal(receipt.operationId,journalOperationId(conversation,batch));assert.equal(receipt.epoch,epoch);}
 await db.withGuard(async guard=>{assert.equal((await guard.raw.get('select count(*) as count from agent_conversations'))?.count,2);assert.equal((await guard.raw.get('select count(*) as count from data_journal_operation_ids'))?.count,2);});await db.shutdown();await db.owner?.close(false);await sql.close();const log=await SqliteLog.open(logPath,{epoch});assert.equal((await log.head()).position,2n);await log.close();
});
