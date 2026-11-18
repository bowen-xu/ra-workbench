/** All three original rollback visibility migration/failure/corruption regressions. */
import assert from'node:assert/strict';import{test}from'node:test';import sqlite3 from'@appthreat/sqlite3';
import{AgentEvent,encodeAgentEvent}from'@research-assistant/agent-core/protocol';
import{deployed,latest,checksums,sqlReceipt,assertUpgraded,restoreBackup,physicalLog}from'./rollback-upgrade-fixture.mts';import{uuid,assertOnlyNew,assertHistory,assertPreserved,preserved}from'./rollback-fixture.mts';import{scalar,rows}from'./reasoning-fixture.mts';
test('real_210_and_211_rolled_back_pairs_with_pending_suffix_upgrade_and_backup_restore_on_212',async()=>{
 for(const version of[210,211]){
  const f=await deployed(version);let store=await f.factory(),database=store.sharedAgentConnection();await database.withGuard(guard=>assertUpgraded(guard.raw,f));await assert.rejects(physicalLog.open(f.logPath(),f.epoch));await assertOnlyNew(database);await restoreBackup(f,await f.backup());await database.shutdown();
  store=await f.factory();database=store.sharedAgentConnection();await database.withGuard(guard=>assertUpgraded(guard.raw,f));await assertOnlyNew(database);await database.shutdown();
 }
});
test('failed_212_registry_transaction_preserves_drained_211_pair_and_recovers_on_reopen',async()=>{
 const f=await deployed(211),injection=await f.sql();await injection.exec("create trigger fail_212 before insert on schema_migrations when new.version=212 begin select raise(abort,'controlled 212 registry failure'); end");await injection.close();await assert.rejects(f.factory());const sql=await f.sql();
 assert.equal(await latest(sql),211);assert.deepEqual(await checksums(sql,211),f.checksums);assert.deepEqual(await sqlReceipt(sql,211),f.sqlReceipt);const state=(await rows(sql,'select epoch,materialized_position from data_runtime_state'))[0];assert.deepEqual([state[0],BigInt(state[1])],[f.epoch,f.acceptedPosition]);await assertHistory(sql,f.ledger.id,f.ledger.events);assertPreserved(f.storedPrefix,await preserved(sql,f.ledger.id));
 assert.equal(Number(await scalar(sql,"select count(*) from sqlite_schema where name='agent_rolled_back_turns'")),0);assert.equal(Number(await scalar(sql,'select count(*) from migration_checksums where version=212')),0);const log=await physicalLog.open(f.logPath(),f.epoch);assert.equal((await log.head()).position,f.acceptedPosition);await log.close();
 const backup=await f.backup(),old=await sqlite3.open(backup);assert.equal(await latest(old),211);assert.deepEqual(await sqlReceipt(old,211),f.sqlReceipt);await old.exec('drop trigger fail_212');await sql.exec('drop trigger fail_212');await old.close();await sql.close();
 await restoreBackup(f,backup);const store=await f.factory(),database=store.sharedAgentConnection();await database.withGuard(guard=>assertUpgraded(guard.raw,f));await assertOnlyNew(database);await database.shutdown();
});
test('invalid_historical_rollback_aborts_all_212_backfill_without_rewriting_old_facts',async()=>{
 const f=await deployed(211),corrupt=uuid(2),marker=AgentEvent.new(corrupt,1n,123n,uuid(999),{type:'conversationRolledBack',turnId:uuid(99),userTurns:1n}),encoded=Buffer.from(encodeAgentEvent(marker)).toString('utf8');
 const raw=await f.sql();await raw.exec('begin');try{await raw.run("insert into agent_conversations(id,title,durable_count) values(?1,'isolated invalid legacy ledger',1)",[corrupt]);await raw.run('insert into agent_items(conversation_id,ordinal,schema_version,payload_json) values(?1,0,1,?2)',[corrupt,encoded]);await raw.exec('commit');}catch(error){await raw.exec('rollback');throw error;}await raw.close();
 for(let round=0;round<2;round++){
  await assert.rejects(f.factory());const sql=await f.sql();assert.equal(await latest(sql),211);assert.deepEqual(await checksums(sql,211),f.checksums);assert.deepEqual(await sqlReceipt(sql,211),f.sqlReceipt);await assertHistory(sql,f.ledger.id,f.ledger.events);assertPreserved(f.storedPrefix,await preserved(sql,f.ledger.id));
  assert.equal(await scalar(sql,'select payload_json from agent_journal_records where conversation_id=?1 and ordinal=0',[corrupt]),encoded);assert.equal(Number(await scalar(sql,"select count(*) from sqlite_schema where name='agent_rolled_back_turns'")),0);assert.equal(Number(await scalar(sql,'select count(*) from migration_checksums where version=212')),0);
  const state=(await rows(sql,'select epoch,materialized_position from data_runtime_state'))[0];assert.deepEqual([state[0],BigInt(state[1])],[f.epoch,f.acceptedPosition]);await sql.close();await using log=await physicalLog.open(f.logPath(),f.epoch);assert.equal((await log.head()).position,f.acceptedPosition);
 }
});
