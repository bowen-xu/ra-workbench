/** Original deployed rollback pairs, checksums, restore and backfill assertions. */
import assert from'node:assert/strict';import{readdir}from'node:fs/promises';import path from'node:path';import sqlite3 from'@appthreat/sqlite3';
import type{Connection}from'../../../services/core/src/storage/connection.mts';import{Database}from'../../../services/core/src/data-interface/database.mts';
import{MIGRATIONS}from'../../../services/core/src/storage/migrations.mts';import{migrate}from'../../../services/core/src/storage/testing-migrations.mts';import{backfillMigrationChecksums}from'../../../services/core/src/storage/integrity.mts';
import{authorizeRollbackIn}from'../../../services/core/src/agent/repository/catalog.mts';
import{factory,physicalLog,withExtension}from'./reasoning-upgrade-fixture.mts';import{rootDir,migrateThrough,scalar,rows as sqlRows}from'./reasoning-fixture.mts';
import{ledger,type Ledger,seedBinding,authorize,append,preserved,assertPreserved,assertHistory,hidden,assertOnlyNew,uuid}from'./rollback-fixture.mts';
export{factory,physicalLog};export const latestVersion=():number=>{const last=MIGRATIONS.at(-1);assert.ok(last);return last.version;};
export function latest(sql:Connection):Promise<number>{return scalar(sql,'select max(version) from schema_migrations').then(Number);}
export async function checksums(sql:Connection,through:number):Promise<readonly(readonly[bigint,string])[]>{return(await sqlRows(sql,'select version,sha256 from migration_checksums where version<=?1 order by version',[through])).map(row=>[BigInt(row[0]),String(row[1])]);}
export async function sqlReceipt(sql:Connection,version:number):Promise<string[]>{return version<211?[]:(await sqlRows(sql,'select json_array(operation_id,epoch,kind,version,hex(fingerprint),sql_fence_position,result_json) from data_sql_operation_receipts order by operation_id')).map(row=>String(row[0]));}
export class Deployed{
 constructor(readonly root:string,readonly ledger:Ledger,readonly version:number,readonly epoch:string,readonly prefixPosition:bigint,readonly acceptedPosition:bigint,readonly checksums:readonly(readonly[bigint,string])[],readonly sqlReceipt:readonly string[],readonly storedPrefix:readonly(readonly string[])[]){}
 sqlPath():string{return path.join(this.root,'research-assistant.sqlite3');}logPath():string{return path.join(this.root,'data-log');}sql():Promise<Connection>{return sqlite3.open(this.sqlPath());}factory(){return factory(this.root);}
 async backup():Promise<string>{const directory=path.join(this.root,'backups'),marker=`v${this.version}-to-v${latestVersion()}`,files=await readdir(directory),found=files.find(name=>path.extname(name)==='.sqlite3'&&name.includes(marker));assert.ok(found);return path.join(directory,found);}
}
export function deployed(version:number):Promise<Deployed>{return deployedWith(version,async()=>{});}
export async function deployedWith(version:number,seed:(database:Database,id:string)=>Promise<void>):Promise<Deployed>{
 const root=await rootDir(),sql=await sqlite3.open(path.join(root,'research-assistant.sqlite3'));await migrateThrough(sql,version);await backfillMigrationChecksums(sql);const recorded=await checksums(sql,version),database=await Database.open(sql,path.join(root,'data-log')),log=await ledger();
 if(version>=211){const command=await authorize(database,log.id),receipt=await database.authorizeRollback(command);assert.equal(receipt.replayed,true);assert.equal(receipt.sqlFence.position,0n);}
 else await database.withGuard(async guard=>{const sql=guard.raw,binding=await seedBinding(sql,log.id);await sql.exec('begin');try{await authorizeRollbackIn(sql,{operationId:uuid(4),conversationId:log.id,binding});await sql.exec('commit');}catch(error){await sql.exec('rollback');throw error;}});
 await seed(database,log.id);const prefix=await append(database,log.events.slice(0,log.firstMarker+1),'immediate'),prefixPosition=BigInt(prefix.length);
 const storedPrefix=await database.withGuard(guard=>preserved(guard.raw,log.id)),receipt=await database.withGuard(guard=>sqlReceipt(guard.raw,version)),pending=await append(database,log.events.slice(log.secondMarker),'automatic'),acceptedPosition=prefixPosition+BigInt(pending.length);
 assert.ok(database.owner);await database.owner.close(false);await sql.close();const observer=await sqlite3.open(path.join(root,'research-assistant.sqlite3'));
 const state=(await sqlRows(observer,'select epoch,materialized_position from data_runtime_state'))[0],epoch=String(state[0]);assert.equal(BigInt(state[1]),prefixPosition);assert.equal(await latest(observer),version);assert.deepEqual(await checksums(observer,version),recorded);assert.deepEqual(await sqlReceipt(observer,version),receipt);
 assert.equal(BigInt(await scalar(observer,"select count(*) from sqlite_schema where name='agent_rolled_back_turns'")),version>=212?1n:0n);if(version>=212)assert.deepEqual(await hidden(observer,log.id),[30,40].map(uuid));await observer.close();
 return new Deployed(root,log,version,epoch,prefixPosition,acceptedPosition,recorded,receipt,storedPrefix);
}
export async function assertUpgraded(sql:Connection,f:Deployed):Promise<void>{
 assert.equal(await latest(sql),latestVersion());assert.deepEqual(await checksums(sql,f.version),f.checksums);assert.deepEqual(await sqlReceipt(sql,f.version),f.sqlReceipt);
 const state=(await sqlRows(sql,'select epoch,materialized_position from data_runtime_state'))[0];assert.deepEqual([state[0],BigInt(state[1])],[f.epoch,f.acceptedPosition]);assert.deepEqual(await hidden(sql,f.ledger.id),[10,20,30,40].map(uuid));assertPreserved(f.storedPrefix,await preserved(sql,f.ledger.id));await assertHistory(sql,f.ledger.id,f.ledger.events);
 assert.equal(Number(await scalar(sql,'select count(*) from pragma_foreign_key_check')),0);assert.equal(Number(await scalar(sql,'select count(*) from migration_checksums where version=212')),1);
}
export async function restoreBackup(f:Deployed,file:string):Promise<void>{
 let sql=await sqlite3.open(file);assert.equal(await latest(sql),f.version);assert.deepEqual(await checksums(sql,f.version),f.checksums);assert.deepEqual(await sqlReceipt(sql,f.version),f.sqlReceipt);assert.equal(BigInt(await scalar(sql,'select materialized_position from data_runtime_state')),f.prefixPosition);await assertHistory(sql,f.ledger.id,f.ledger.events.slice(0,f.ledger.firstMarker+1));
 const logPath=withExtension(file,'raft'),locked=await Database.lockExistingPair(sql,logPath);assert.ok(locked);assert.equal((await locked.head()).position,f.acceptedPosition);
 const prepared=await Database.prepareSchemaMigration(sql,logPath,locked);sql=prepared.connection;assert.equal(await latest(sql),f.version);await assertHistory(sql,f.ledger.id,f.ledger.events);await assert.rejects(physicalLog.open(logPath,f.epoch));
 await migrate(sql);const database=await Database.open(sql,logPath,prepared.log);await database.withGuard(guard=>assertUpgraded(guard.raw,f));await assertOnlyNew(database);await database.shutdown();
}
