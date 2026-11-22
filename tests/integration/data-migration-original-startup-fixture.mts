// Direct port: storage_startup_tests.rs Fixture and its original deployed-v207 suffix.
import assert from 'node:assert/strict';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import sqlite3 from '@appthreat/sqlite3';
import {AgentEvent} from '@research-assistant/agent-core/protocol';
import type {EventPayload} from '@research-assistant/agent-core/protocol';
import {SqliteLog} from '@research-assistant/data-runtime/sqlite';
import {Database} from '../../services/core/src/data-interface/database.mts';
import {JournalCommand} from '../../services/core/src/data-interface/journal.mts';
import {prepare} from '../../services/core/src/storage/startup.mts';
import {backfillMigrationChecksums} from '../../services/core/src/storage/integrity.mts';
import type {Connection} from '../../services/core/src/storage/connection.mts';
import {openNoteProjectionRuntime} from '../../services/core/src/notes/catalog/node-runtime.mts';
import {registerProjectionFunctions} from '../../services/core/src/notes/projection-functions.mts';
import {migrateThrough,value} from './data-migration-original-fixture.mts';
import {upgradeFilename} from './data-migration-original-upgrade-fixture.mts';
export const STARTUP_BODY='合成🙂\0\n恢复';
export class StartupFixture {
 private constructor(readonly file:string,readonly item:string,readonly epoch:string){}
 get root(){return path.dirname(this.file);}
 get logPath(){return path.join(this.root,'data-log.sqlite');}
 async connection(){const sql=await sqlite3.open(this.file);await sql.exec('pragma busy_timeout=0;');return sql;}
 async withSql<T>(read:(sql:Connection)=>Promise<T>){const sql=await this.connection(),projection=await openNoteProjectionRuntime();registerProjectionFunctions(sql,projection);try{return await read(sql);}finally{projection.close();await sql.close();}}
 async prepare(){const sql=await this.connection(),projection=await openNoteProjectionRuntime();registerProjectionFunctions(sql,projection);try{const prepared=await prepare(sql,this.logPath,await Database.lockExistingPair(sql,this.logPath));const close=sql.close.bind(sql);let closed=false;sql.close=async()=>{if(closed)return;closed=true;try{projection.close();}finally{await close();}};return prepared;}catch(cause){projection.close();try{await sql.close();}catch{}throw cause;}}
 async assertPending(){assert.equal(await this.withSql(sql=>value(sql,'select materialized_position from data_runtime_state')),1);const log=await SqliteLog.open(this.logPath,{epoch:this.epoch});try{const head=await log.head();assert.equal(head.position,3n);assert.equal(head.compacted,0n);}finally{await log.close();}}
 static async create(){const file=await upgradeFilename('research-assistant.sqlite3'),sql=await sqlite3.open(file),projection=await openNoteProjectionRuntime();registerProjectionFunctions(sql,projection);try{await migrateThrough(sql,207,projection);await backfillMigrationChecksums(sql);await sql.exec('pragma journal_mode=wal;');const db=await Database.open(sql,path.join(path.dirname(file),'data-log.sqlite')),id=randomUUID(),turn=randomUUID(),item=randomUUID(),event=(seq:bigint,payload:EventPayload)=>AgentEvent.new(id,seq,seq,'00000000-0000-0000-0000-00000000002a',payload),write=(expected:bigint,events:readonly AgentEvent[],title:string|null,mode:'immediate'|'automatic')=>db.write(JournalCommand.new(id,randomUUID(),expected,events,title,1790000000000n),{mode});await write(0n,[event(1n,{type:'turnStarted',taskKind:'regular',turnId:turn,contextSnapshotId:randomUUID(),model:{providerId:'fixture',modelId:'fixture',revision:null}}),event(2n,{type:'itemStarted',turnId:turn,itemId:item,kind:{type:'assistantMessage'}})],'startup fixture','immediate');const epoch=String(await db.withGuard(guard=>value(guard.raw,'select epoch from data_runtime_state')));await write(2n,[event(3n,{type:'textDelta',turnId:turn,itemId:item,text:'合成🙂\0\n'})],null,'automatic');await write(3n,[event(4n,{type:'textDelta',turnId:turn,itemId:item,text:'恢复'}),event(5n,{type:'itemCompleted',turnId:turn,itemId:item})],null,'automatic');await db.owner!.close(false);projection.close();await sql.close();const fixture=new StartupFixture(file,item,epoch);await fixture.assertPending();return fixture;}catch(cause){projection.close();if(sql.open)await sql.close();throw cause;}}
}
