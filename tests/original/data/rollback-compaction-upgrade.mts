/** Original213 must not refence old submissions, including all failure/reopen checks. */
import assert from'node:assert/strict';import{test}from'node:test';import sqlite3 from'@appthreat/sqlite3';
import{fixture,assertFrozenDefinitions,assert213,tableCount,assertOriginalSubmission,schema,assertFailed213}from'./rollback-compaction-fixture.mts';import{physicalLog,restoreBackup,latest}from'./rollback-upgrade-fixture.mts';import{uuid}from'./rollback-fixture.mts';
test('real_212_pending_pair_upgrades_to_213_and_restores_old_backup_without_refencing',async()=>{
 assertFrozenDefinitions();const{fixture:f,original,stored}=await fixture();let store=await f.factory(),database=store.sharedAgentConnection();
 await database.withGuard(async guard=>{const sql=guard.raw;await assert213(sql,f,original,stored);await assert.rejects(sql.run('insert into agent_compaction_preparations(conversation_id,request_id,expected_revision) values(?1,?2,0)',[original.conversation_id,uuid(778)]));for(const invalid of[-1n,9007199254740992n])await assert.rejects(sql.run('insert into agent_compaction_preparations(conversation_id,request_id,expected_revision) values(?1,?2,?3)',[original.conversation_id,original.request_id,invalid]));await assert213(sql,f,original,stored);});
 await assert.rejects(physicalLog.open(f.logPath(),f.epoch));const backup=await f.backup(),old=await sqlite3.open(backup);assert.equal(await latest(old),212);assert.equal(await tableCount(old),0);await assertOriginalSubmission(old,original,stored);await old.close();
 await restoreBackup(f,backup);const restored=await sqlite3.open(backup);await assert213(restored,f,original,stored);await restored.close();await database.shutdown();
 store=await f.factory();database=store.sharedAgentConnection();await database.withGuard(guard=>assert213(guard.raw,f,original,stored));await database.shutdown();
});
test('failed_213_registration_rolls_back_ddl_after_212_drain_and_reopens_safely',async()=>{
 const{fixture:f,original,stored}=await fixture(),injected=await f.sql();await injected.exec("create trigger reject_213 before insert on schema_migrations when new.version=213 begin select raise(abort,'controlled 213 registration failure'); end");const originalSchema=await schema(injected);await injected.close();let firstBackup:string|null=null;
 for(let round=0;round<2;round++){await assert.rejects(f.factory());firstBackup??=await f.backup();const sql=await f.sql();await assertFailed213(sql,f,original,stored);assert.deepEqual(await schema(sql),originalSchema);await sql.close();await using log=await physicalLog.open(f.logPath(),f.epoch);assert.equal((await log.head()).position,f.acceptedPosition);}
 assert.ok(firstBackup);const old=await sqlite3.open(firstBackup);assert.equal(await latest(old),212);assert.equal(await tableCount(old),0);await assertOriginalSubmission(old,original,stored);await old.exec('drop trigger reject_213');await old.close();
 await restoreBackup(f,firstBackup);const restored=await sqlite3.open(firstBackup);await assert213(restored,f,original,stored);await restored.close();const raw=await f.sql();await raw.exec('drop trigger reject_213');await raw.close();
 const store=await f.factory(),database=store.sharedAgentConnection();await database.withGuard(guard=>assert213(guard.raw,f,original,stored));await database.shutdown();
});
