/** Original real207 paired-log drain, backup restore and failed208 upgrade regressions. */
import assert from'node:assert/strict';import{test}from'node:test';import{randomUUID}from'node:crypto';import{mkdir,writeFile}from'node:fs/promises';import path from'node:path';import sqlite3 from'@appthreat/sqlite3';
import{Database}from'../../../services/core/src/data-interface/database.mts';import{prepare}from'../../../services/core/src/storage/startup.mts';import{backupBeforePendingMigrationsLocked}from'../../../services/core/src/storage/backup.mts';
import{MIGRATIONS}from'../../../services/core/src/storage/migrations.mts';import{migrate}from'../../../services/core/src/storage/testing-migrations.mts';
import{openNoteProjectionRuntime}from'../../../services/core/src/notes/catalog/node-runtime.mts';import{registerProjectionFunctions}from'../../../services/core/src/notes/projection-functions.mts';
import{deployed,physicalLog,backupPath,maxVersion,messages,schema,withExtension,assert207Checksum,factory,sql207}from'./reasoning-upgrade-fixture.mts';
import{OLD_BODY,physical,receipts,history,assertEvents,assertFk,scalar,rows,rootDir,write,accepted,delta,part,summaryKind,applyMigration}from'./reasoning-fixture.mts';
function migration(version:number):string{const source=MIGRATIONS.find(m=>m.version===version);assert.ok(source);return source.sql;}
const latest=():number=>{const value=MIGRATIONS.at(-1);assert.ok(value);return value.version;};
test('factory_drains_real_207_suffix_before_208_209_210_and_restores_its_old_pair_backup',async()=>{
 const fixture=await deployed();let store=await fixture.factory(),database=store.sharedAgentConnection();
 const upgraded=await database.withGuard(async guard=>{const sql=guard.raw;assert.equal(await maxVersion(sql),latest());await assert207Checksum(sql);await assertFk(sql);assertEvents(await history(sql,fixture.id),fixture.expected);assert.equal(await scalar(sql,'select body from agent_messages where item_id=?1',[fixture.oldItem]),OLD_BODY);const state=(await rows(sql,'select epoch,materialized_position from data_runtime_state'))[0];assert.deepEqual([state[0],BigInt(state[1])],[fixture.epoch,3n]);return{physical:await physical(sql,fixture.id),receipts:await receipts(sql),messages:await messages(sql)};});
 await assert.rejects(physicalLog.open(fixture.logPath(),fixture.epoch));const backup=await backupPath(fixture.root);assert.ok(path.basename(backup).includes(`v207-to-v${latest()}`));
 let old=await sqlite3.open(backup);assert.equal(await maxVersion(old),207);assert.equal(Number(await scalar(old,'select materialized_position from data_runtime_state')),1);
 const backupLog=withExtension(backup,'raft'),locked=await Database.lockExistingPair(old,backupLog),oldProjection=await openNoteProjectionRuntime();registerProjectionFunctions(old,oldProjection);const prepared=await prepare(old,backupLog,locked);old=prepared.connection;
 assert.equal(await maxVersion(old),207);assertEvents(await history(old,fixture.id),fixture.expected);assert.deepEqual(await physical(old,fixture.id),upgraded.physical);assert.deepEqual(await receipts(old),upgraded.receipts);assert.deepEqual(await messages(old),upgraded.messages);
 await applyMigration(old,208,migration(208));assert.equal(await maxVersion(old),208);assert.deepEqual(await physical(old,fixture.id),upgraded.physical);assert.deepEqual(await receipts(old),upgraded.receipts);
 await applyMigration(old,209,migration(209));assert.equal(await maxVersion(old),209);assert.deepEqual(await physical(old,fixture.id),upgraded.physical);assert.deepEqual(await receipts(old),upgraded.receipts);
 await migrate(old);const restored=await Database.openWithLog(old,backupLog,prepared.log);await restored.withGuard(async guard=>assertEvents(await history(guard.raw,fixture.id),fixture.expected));await restored.shutdown();oldProjection.close();
 const summary=randomUUID(),turn=randomUUID(),expected=[...fixture.expected];expected.push(...await write(database,fixture.id,BigInt(expected.length),[{type:'itemStarted',turnId:turn,itemId:summary,kind:summaryKind([])},delta(turn,summary,'0','draft'),accepted(turn,summary,'新的🙂\0',[part('0',0,Buffer.byteLength('新的🙂\0'))])],null,'automatic'));
 const combined=await database.withGuard(guard=>receipts(guard.raw));assert.deepEqual(combined.slice(0,3),upgraded.receipts);assert.equal(combined.length,4);await database.shutdown();
 store=await fixture.factory();database=store.sharedAgentConnection();await database.withGuard(async guard=>{assert.deepEqual(await receipts(guard.raw),combined);assertEvents(await history(guard.raw,fixture.id),expected);});await database.shutdown();
});
test('failed_208_transaction_rolls_back_schema_but_retains_207_drain_and_backup',async()=>{
 const fixture=await deployed(),raw=await fixture.sql();let locked=await Database.lockExistingPair(raw,fixture.logPath());
 const backup=await backupBeforePendingMigrationsLocked(raw,path.join(fixture.root,'backups'),locked);assert.ok(backup);
 const prepared=await prepare(raw,fixture.logPath(),locked),sql=prepared.connection;locked=prepared.log;
 const originalPhysical=await physical(sql,fixture.id),originalReceipts=await receipts(sql),originalMessages=await messages(sql);
 await sql.exec("create trigger fail_reasoning_migration before insert on schema_migrations when new.version=208 begin select raise(abort,'controlled 208 rollback'); end");const originalSchema=await schema(sql);
 await assert.rejects(applyMigration(sql,208,migration(208)));assert.deepEqual(await schema(sql),originalSchema);assert.equal(await maxVersion(sql),207);await assert207Checksum(sql);await assertFk(sql);
 assert.deepEqual(await physical(sql,fixture.id),originalPhysical);assert.deepEqual(await receipts(sql),originalReceipts);assert.deepEqual(await messages(sql),originalMessages);assertEvents(await history(sql,fixture.id),fixture.expected);
 assert.equal(Number(await scalar(sql,'select materialized_position from data_runtime_state')),3);assert.equal(Number(await scalar(sql,'select count(*) from migration_checksums where version=208')),0);
 const old=await sqlite3.open(backup);assert.equal(await maxVersion(old),207);assert.equal(Number(await scalar(old,'select materialized_position from data_runtime_state')),1);await old.close();
 await using oldLog=await physicalLog.open(withExtension(backup,'raft'),fixture.epoch);assert.equal((await oldLog.head()).position,3n);
 await sql.exec('drop trigger fail_reasoning_migration');await sql.close();if(locked!==null)await locked.close();
 const store=await fixture.factory(),database=store.sharedAgentConnection();await database.withGuard(async guard=>assertEvents(await history(guard.raw,fixture.id),fixture.expected));await database.shutdown();
});
test('preparing_zero_upgrades_from_missing_initialized_or_partial_log_and_reopens',async()=>{
 for(const mode of['missing','initialized','partial']){
  const root=await rootDir(),epoch=randomUUID(),sql=await sql207(path.join(root,'research-assistant.sqlite3'));await sql.run("insert into data_runtime_state values(1,1,?1,0,'preparing')",[epoch]);await sql.close();const logPath=path.join(root,'data-log');
  if(mode==='initialized'){const log=await physicalLog.open(logPath,epoch);await log.close();}else if(mode==='partial'){await mkdir(logPath);await writeFile(path.join(logPath,'LOCK'),new Uint8Array());}
  let store=await factory(root),database=store.sharedAgentConnection();await database.withGuard(async guard=>{const sql=guard.raw;assert.equal(await maxVersion(sql),latest());await assertFk(sql);await assert207Checksum(sql);const state=(await rows(sql,'select epoch,bootstrap_state,materialized_position from data_runtime_state'))[0];assert.deepEqual([state[0],state[1],BigInt(state[2])],[epoch,'ready',0n]);});
  const old=await sqlite3.open(await backupPath(root));assert.equal(await maxVersion(old),207);assert.equal(await scalar(old,'select bootstrap_state from data_runtime_state'),'preparing');await old.close();await database.shutdown();
  store=await factory(root);database=store.sharedAgentConnection();assert.equal(await database.withGuard(guard=>scalar(guard.raw,'select epoch from data_runtime_state')),epoch);await database.shutdown();
 }
});
