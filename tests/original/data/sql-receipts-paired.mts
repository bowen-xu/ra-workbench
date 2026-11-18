/** Both original207/210 ->211 paired drain/backup and failed registry tests. */
import assert from'node:assert/strict';import{test}from'node:test';import sqlite3 from'@appthreat/sqlite3';
import{deployed,latest,latestVersion,indexed,history,backup,assertBackupRestores,physicalLog}from'./sql-receipts-paired-fixture.mts';import{scalar,rows,assertEvents}from'./reasoning-fixture.mts';
test('real_207_and_210_pending_pairs_drain_before_211_and_backup_reopens_with_original_epoch',async()=>{
 for(const version of[207,210]){
  const f=await deployed(version);let store=await f.factory(),database=store.sharedAgentConnection();await database.withGuard(async guard=>{assert.equal(await latest(guard.raw),latestVersion());await indexed(guard.raw,f);assertEvents(await history(guard.raw,f.id),f.events);});
  await assert.rejects(physicalLog.open(f.logPath(),f.epoch));await assertBackupRestores(f,await backup(f));await database.shutdown();
  store=await f.factory();database=store.sharedAgentConnection();await database.withGuard(async guard=>{await indexed(guard.raw,f);assertEvents(await history(guard.raw,f.id),f.events);});await database.shutdown();
 }
});
test('failed_real_211_rolls_back_only_its_transaction_after_old_pair_drain_then_reopens',async()=>{
 const f=await deployed(207),injection=await f.sql();await injection.exec("create trigger fail_211 before insert on schema_migrations when new.version=211 begin select raise(abort,'controlled 211 failure'); end");await injection.close();await assert.rejects(f.factory());const sql=await f.sql();
 assert.equal(await latest(sql),210);assertEvents(await history(sql,f.id),f.events);const state=(await rows(sql,'select epoch,materialized_position from data_runtime_state'))[0];assert.deepEqual([state[0],BigInt(state[1])],[f.epoch,2n]);
 assert.equal(Number(await scalar(sql,"select count(*) from sqlite_schema where name in ('data_sql_operation_receipts','data_journal_operation_ids')")),0);assert.equal(Number(await scalar(sql,'select count(*) from migration_checksums where version=211')),0);
 const log=await physicalLog.open(f.logPath(),f.epoch);assert.equal((await log.head()).position,2n);await log.close();const file=await backup(f),old=await sqlite3.open(file);assert.equal(await latest(old),207);await old.close();
 await sql.exec('drop trigger fail_211');await sql.close();const saved=await sqlite3.open(file);await saved.exec('drop trigger fail_211');await saved.close();await assertBackupRestores(f,file);
 const store=await f.factory(),database=store.sharedAgentConnection();await database.withGuard(async guard=>{assert.equal(await latest(guard.raw),latestVersion());await indexed(guard.raw,f);assertEvents(await history(guard.raw,f.id),f.events);});await database.shutdown();
});
