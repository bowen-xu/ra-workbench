/** Complete original sql_immediate_receipts/paired.rs old-pair helpers. */
import assert from'node:assert/strict';import{randomUUID}from'node:crypto';import{readdir}from'node:fs/promises';import path from'node:path';import sqlite3 from'@appthreat/sqlite3';
import{AgentEvent}from'@research-assistant/agent-core/protocol';import{HistoryQuery}from'@research-assistant/agent-core/conversation';
import{parse,v5}from'../../../services/core/src/runtime/uuid.mts';import{Database}from'../../../services/core/src/data-interface/database.mts';import{JournalCommand}from'../../../services/core/src/data-interface/journal.mts';
import type{Connection}from'../../../services/core/src/storage/connection.mts';import{migrate}from'../../../services/core/src/storage/testing-migrations.mts';import{backfillMigrationChecksums}from'../../../services/core/src/storage/integrity.mts';
import{factory,physicalLog,withExtension}from'./reasoning-upgrade-fixture.mts';import{latest,latestVersion}from'./rollback-upgrade-fixture.mts';import{rootDir,migrateThrough,scalar,rows,assertEvents,journal}from'./reasoning-fixture.mts';
export{factory,physicalLog,latest,latestVersion};
export class Deployed{
 constructor(readonly root:string,readonly id:string,readonly batches:readonly[string,string],readonly events:readonly AgentEvent[],readonly epoch:string,readonly version:number){}
 sqlPath():string{return path.join(this.root,'research-assistant.sqlite3');}logPath():string{return path.join(this.root,'data-log');}sql():Promise<Connection>{return sqlite3.open(this.sqlPath());}factory(){return factory(this.root);}
}
export async function deployed(version:number):Promise<Deployed>{
 const root=await rootDir(),sql=await sqlite3.open(path.join(root,'research-assistant.sqlite3'));await migrateThrough(sql,version);await backfillMigrationChecksums(sql);const database=await Database.open(sql,path.join(root,'data-log')),id=randomUUID(),batches:[string,string]=[randomUUID(),randomUUID()],events:AgentEvent[]=[];let epoch='00000000-0000-0000-0000-000000000000';
 for(let index=0;index<batches.length;index++){
  const seq=BigInt(index)+1n,event=AgentEvent.new(id,seq,seq,randomUUID(),{type:'itemAccepted',turnId:randomUUID(),itemId:randomUUID(),kind:'assistantMessage',text:`deployed ${version} 合成🙂\0 ${index}`,phase:null,source:null});
  const command=JournalCommand.new(id,batches[index],seq-1n,[event],index===0?'paired identity':null,1790000000000n+BigInt(index)),receipt=await database.write(command,{mode:index===0?'immediate':'automatic'});assert.equal(receipt.position,seq);epoch=receipt.epoch;events.push(event);
 }
 assert.ok(database.owner);await database.owner.close(false);await sql.close();const f=new Deployed(root,id,batches,events,epoch,version),observer=await f.sql();assert.equal(Number(await scalar(observer,'select materialized_position from data_runtime_state')),1);await observer.close();return f;
}
export async function history(sql:Connection,id:string):Promise<AgentEvent[]>{await sql.exec('begin');try{const items=(await journal.readHistoryIn(sql,HistoryQuery.new(id,0n,500n))).items;await sql.exec('commit');return items;}catch(error){await sql.exec('rollback');throw error;}}
export async function indexed(sql:Connection,f:Deployed):Promise<void>{
 assert.equal(Number(await scalar(sql,'select count(*) from data_journal_operation_ids')),2);for(const batch of f.batches)assert.equal(await scalar(sql,'select operation_id from data_journal_operation_ids where conversation_id=?1 and batch_id=?2',[f.id,batch]),v5(parse(batch),f.id));
 assert.equal(Number(await scalar(sql,'select count(*) from data_operation_receipts')),2);assert.equal(Number(await scalar(sql,'select count(*) from data_sql_operation_receipts')),0);
 const state=(await rows(sql,'select epoch,materialized_position from data_runtime_state'))[0];assert.deepEqual([state[0],BigInt(state[1])],[f.epoch,2n]);assert.equal(Number(await scalar(sql,'select count(*) from pragma_foreign_key_check')),0);
}
export async function backup(f:Deployed):Promise<string>{const directory=path.join(f.root,'backups'),marker=`v${f.version}-to-v${latestVersion()}`,files=await readdir(directory),found=files.find(file=>path.extname(file)==='.sqlite3'&&file.includes(marker));assert.ok(found);return path.join(directory,found);}
export async function assertBackupRestores(f:Deployed,file:string):Promise<void>{
 let sql=await sqlite3.open(file);assert.equal(await latest(sql),f.version);assert.equal(Number(await scalar(sql,'select materialized_position from data_runtime_state')),1);const logPath=withExtension(file,'raft'),locked=await Database.lockExistingPair(sql,logPath);assert.ok(locked);assert.equal((await locked.head()).position,2n);
 const prepared=await Database.prepareSchemaMigration(sql,logPath,locked);sql=prepared.connection;assert.equal(await latest(sql),f.version);assertEvents(await history(sql,f.id),f.events);await migrate(sql);const restored=await Database.open(sql,logPath,prepared.log);
 await restored.withGuard(async guard=>{assert.equal(await latest(guard.raw),latestVersion());await indexed(guard.raw,f);assertEvents(await history(guard.raw,f.id),f.events);});await restored.shutdown();
}
