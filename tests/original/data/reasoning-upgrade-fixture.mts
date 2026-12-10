/** Complete original storage_reasoning_upgrade_tests.rs deployment/factory helpers. */
import assert from'node:assert/strict';import{randomUUID}from'node:crypto';import{readdir}from'node:fs/promises';import path from'node:path';import sqlite3 from'@appthreat/sqlite3';
import type{AgentEvent}from'@research-assistant/agent-core/protocol';import{AppStore}from'../../../services/core/src/storage/app-store.mts';
import{RuntimeEvents}from'../../../services/core/src/runtime-events.mts';import{EditorBarrier}from'../../../services/core/src/agent/text-tools/editor-barrier.mts';import{DeliveryTools}from'../../../services/core/src/agent/workspace-delivery-tool.mts';
import{source as writingSource}from'../../../services/core/tests/original/workspace-resources/test-sources.mts';import{source as contextSource}from'../../../services/core/src/app/context-catalog.mts';
import{backfillMigrationChecksums}from'../../../services/core/src/storage/integrity.mts';import type{Connection}from'../../../services/core/src/storage/connection.mts';import{openNoteProjectionRuntime}from'../../../services/core/src/notes/catalog/node-runtime.mts';
import{Database}from'../../../services/core/src/data-interface/database.mts';import{registerProjectionFunctions}from'../../../services/core/src/notes/projection-functions.mts';import type{OriginalPhysicalBindings}from'./physical-types.mts';import{originalPhysicalBindings}from'./physical-bindings-node.mts';
import{OLD_BODY,rootDir,write,rows,scalar}from'./reasoning-fixture.mts';import{migrateThrough}from'../../../services/core/tests/original/storage-migration-fixture.mts';
export const physicalLog:OriginalPhysicalBindings=originalPhysicalBindings;
export async function factory(root:string):Promise<AppStore>{
 const events=new RuntimeEvents(()=>{}),projectionRuntime=await openNoteProjectionRuntime();
 const store=await AppStore.openWithPaths({dataDirectory:root,agentConfigurationDirectory:path.join(root,'configuration')},{
  noteProjectionRuntime:projectionRuntime,
  nativeNoteTrace:undefined,workspaceContextSource:undefined,workspaceResourceSource:writingSource(),paperMetadataSource:undefined,retrievalTraceSource:undefined,retrievalPreviewSource:undefined,semanticIndexSource:undefined,paperPortraitSource:undefined,
  contextCatalogSource:contextSource(),generationPolicySource:undefined,paperGenerationSource:undefined,paperReadingSource:undefined,paperAnalysisSource:undefined,candidateRecoverySource:undefined,writingCompileFeedbackSource:undefined,
  ...(process.platform==='darwin'?{writingWorkspaceCompileSource:undefined}:{}),...(process.platform!=='win32'?{executionWorkspaceSource:undefined}:{}),
  textEditors:EditorBarrier.forEvents(events),workspaceDeliveryTools:DeliveryTools.forEvents(events),events,
 });
 const database=store.sharedAgentConnection(),close=database.close.bind(database);
 database.shutdown=async()=>{try{await close();}finally{projectionRuntime.close();}};
 return store;
}
export async function sql207(file:string):Promise<Connection>{const sql=await sqlite3.open(file),projection=await openNoteProjectionRuntime();try{await migrateThrough(sql,207,projection);await backfillMigrationChecksums(sql);await sql.exec('pragma journal_mode=wal');return sql;}finally{projection.close();}}
export class Deployed{
 constructor(readonly root:string,readonly id:string,readonly oldItem:string,readonly epoch:string,readonly expected:AgentEvent[]){}
 sqlPath():string{return path.join(this.root,'research-assistant.sqlite3');}logPath():string{return path.join(this.root,'data-log.sqlite');}
 async sql():Promise<Connection>{const sql=await sqlite3.open(this.sqlPath()),projection=await openNoteProjectionRuntime();registerProjectionFunctions(sql,projection);await sql.exec('pragma foreign_keys=on');return sql;}
 factory():Promise<AppStore>{return factory(this.root);}
}
export async function deployed():Promise<Deployed>{
 const root=await rootDir(),sql=await sql207(path.join(root,'research-assistant.sqlite3')),database=await Database.open(sql,path.join(root,'data-log.sqlite')),id=randomUUID(),turn=randomUUID(),oldItem=randomUUID();
 const expected=await write(database,id,0n,[{type:'itemStarted',turnId:turn,itemId:oldItem,kind:{type:'assistantMessage'}},{type:'textDelta',turnId:turn,itemId:oldItem,text:'旧🙂\0'}],'deployed 207','immediate');
 const epoch=await database.withGuard(async guard=>String(await scalar(guard.raw,'select epoch from data_runtime_state')));
 expected.push(...await write(database,id,2n,[{type:'textDelta',turnId:turn,itemId:oldItem,text:'\n保真'},{type:'itemAccepted',turnId:turn,itemId:oldItem,kind:{type:'assistantMessage'},text:OLD_BODY,phase:null,source:null}],null,'automatic'));
 const user=randomUUID();expected.push(...await write(database,id,4n,[{type:'itemStarted',turnId:turn,itemId:user,kind:{type:'userMessage'}},{type:'textDelta',turnId:turn,itemId:user,text:'旧 user\n'},{type:'itemCompleted',turnId:turn,itemId:user}],null,'automatic'));
 assert.ok(database.owner);await database.owner.close(false);await sql.close();
 const result=new Deployed(root,id,oldItem,epoch,expected),observer=await result.sql();assert.equal(BigInt(await scalar(observer,'select materialized_position from data_runtime_state')),1n);await observer.close();
 await using log=await physicalLog.open(result.logPath(),epoch);assert.equal((await log.head()).position,3n);return result;
}
export async function messages(sql:Connection):Promise<unknown[][]>{return rows(sql,'select rowid,conversation_id,item_id,turn_id,role,start_ordinal,last_ordinal,completed,body from agent_messages order by rowid');}
export async function maxVersion(sql:Connection):Promise<number>{return Number(await scalar(sql,'select max(version) from schema_migrations'));}
export function schema(sql:Connection):Promise<unknown[][]>{return rows(sql,'select type,name,tbl_name,sql from sqlite_schema order by type,name');}
export async function backupPath(root:string):Promise<string>{const dir=path.join(root,'backups'),files=await readdir(dir);const found=files.find(p=>path.extname(p)==='.sqlite3');assert.ok(found);return path.join(dir,found);}
export const withExtension=(file:string,extension:string):string=>path.join(path.dirname(file),path.basename(file,path.extname(file))+'.'+extension);
export async function assert207Checksum(sql:Connection):Promise<void>{assert.equal(await scalar(sql,'select sha256 from migration_checksums where version=207'),'0cf807e4c7f6463cb687267e2cb48f994527a3c2e160ae7ead5b908ec943da5d');}
