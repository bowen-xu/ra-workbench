// Direct port: sql_immediate/queue_edit/tests.rs fixture and committed outcome matcher.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {openFixtureConnection} from '../../services/core/tests/original/agent/sqlite-fixture-owner.mts';
import type {QueueEdit} from '@research-assistant/agent-core/input-queue';
import type {Connection} from '../../services/core/src/storage/connection.mts';
import {Database} from '../../services/core/src/data-interface/database.mts';
import {QueueEditIntent} from '../../services/core/src/data-interface/sql-immediate/queue-edit/types.mts';
import type {QueueEditOutcome} from '../../services/core/src/data-interface/sql-immediate/queue-edit/types.mts';
import {migrate} from '../../services/core/src/storage/testing-migrations.mts';
import * as inputQueue from '../../services/core/src/agent/repository/input-queue.mts';
import {upgradeFilename} from './data-migration-original-upgrade-fixture.mts';
export function changeIntent(base:QueueEditIntent,change:Partial<QueueEditIntent>){const value={...base,...change};return new QueueEditIntent(value.conversationId,value.requestId,value.expectedRevision,value.expectedEpoch,value.scope,value.edit);}
export function committed(value:QueueEditOutcome){assert.equal(value.kind,'committed','typed proof required');return [value.queue,value.receipt] as const;}
export function storageFailure(error:unknown,kind:string){return typeof error==='object'&&error!==null&&'kind' in error&&error.kind==='Storage'&&'original' in error&&typeof error.original==='object'&&error.original!==null&&'kind' in error.original&&error.original.kind===kind;}
export class QueueFixture {
 constructor(readonly file:string,readonly sql:Connection,readonly db:Database,readonly intent:QueueEditIntent){}
 static async create(){const file=await upgradeFilename('queue.sqlite3'),sql=await openFixtureConnection(file);await migrate(sql);const conversation=randomUUID();await sql.run("insert into agent_conversations(id,title) values(?1,'Synthetic queue edit')",conversation);const db=await Database.open(sql,path.join(path.dirname(file),'data-log.sqlite')),text='synthetic queue🙂';return new QueueFixture(file,sql,db,new QueueEditIntent(conversation,randomUUID(),0n,null,{kind:'context'},{kind:'add',input:{id:randomUUID(),text,userInput:[{type:'text',text,textElements:[]}],origin:null}}));}
 next(revision:bigint,edit:QueueEdit){return changeIntent(this.intent,{requestId:randomUUID(),expectedRevision:revision,edit});}
 observer(){return openFixtureConnection(this.file);}
 queue(){return this.db.withGuard(guard=>inputQueue.readChecked(guard.raw,this.intent.conversationId,async()=>{}));}
 async count(){const sql=await this.observer();try{return [Number((await sql.get('select count(*) as count from agent_input_queue_receipts'))?.count),Number((await sql.get("select count(*) as count from data_sql_operation_receipts where kind='agent.input_queue.edit'"))?.count)] as const;}finally{await sql.close();}}
 async proof(){const sql=await this.observer();try{const row=await sql.get('select fingerprint,epoch,sql_fence_position,result_json from data_sql_operation_receipts where operation_id=?1',this.intent.requestId);return [row!.fingerprint,row!.epoch,row!.sql_fence_position,row!.result_json] as const;}finally{await sql.close();}}
 legacy(){const c=this.intent;return this.db.withGuard(guard=>inputQueue.applyChecked(guard.raw,c.conversationId,c.requestId,c.expectedRevision,c.lowered(),async()=>{}));}
 async close(){await this.db.owner!.close(false);await this.sql.close();}
 async reopen(){await this.close();const sql=await openFixtureConnection(this.file);return new QueueFixture(this.file,sql,await Database.open(sql,path.join(path.dirname(this.file),'data-log.sqlite')),this.intent);}
}
