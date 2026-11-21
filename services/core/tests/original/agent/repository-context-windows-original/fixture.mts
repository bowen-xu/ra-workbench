import {DataError} from '../../../../src/data-interface/error.mts';
import type {Database} from '../../../../src/data-interface/database.mts';
import {observeSql} from '../../../../src/storage/sql-authorizer.mts';
// Original context_windows_tests fixture/append and rollback test helpers.
import assert from 'node:assert/strict';import sqlite3 from '@appthreat/sqlite3';
import {AgentEvent,type EventPayload} from '@research-assistant/agent-core/protocol';
import {type ContextCheckpoint,install} from '../../../../src/agent/repository/context-windows.mts';
import {createConversation,appendBatch} from '../../../../src/agent/repository/journal.mts';
import type {Connection} from '../../../../src/storage/connection.mts';
import {LEGACY_MIGRATIONS} from '../../../../src/storage/migrations.mts';
import {backfillMigrationChecksums} from '../../../../src/storage/integrity.mts';
export {raw,id,count,kind,temporary} from '../repository-storage-original/fixture.mts';
import {id} from '../repository-storage-original/fixture.mts';
import {openFixtureConnection} from '../sqlite-fixture-owner.mts';
import {migrateThrough} from '../../storage-migration-fixture.mts';
export {migrateThrough};export {migrate} from '../../../../src/storage/testing-migrations.mts';export {backfillMigrationChecksums};
export {v7} from '../../../../src/runtime/uuid.mts';export {AgentCancellation} from '../../../../src/agent/cancellation.mts';export {Database} from '../../../../src/data-interface/database.mts';
export type {Connection,ContextCheckpoint};
export const clone=<T,>(value:T):{-readonly[K in keyof T]:T[K]}=>structuredClone(value);
export async function fixture(db:Connection):Promise<ContextCheckpoint>{await migrateThrough(db,124);const conversation=id(),turn=id(),model={providerId:'fixture',modelId:'model',revision:null};await createConversation(db,conversation,'c');await append(db,conversation,0n,{type:'turnStarted',taskKind:'regular',turnId:turn,contextSnapshotId:id(),model});return {schema_version:1,window_id:id(),conversation_id:conversation,turn_id:turn,source_watermark:1n,previous_window_id:null,binding:{model,strategy_id:'fixture.text',state_schema:1,kind:'text_summary'},credential_scope_id:null,phase:'manual',output:{kind:'text_summary',value:'verified evidence and remaining work'},retained:[],canonical_context:null};}
export async function append(db:Connection,conversation:string,watermark:bigint,payload:EventPayload):Promise<void>{await appendBatch(db,conversation,id(),watermark,[AgentEvent.new(conversation,watermark+1n,1n,id(),payload)]);}
export async function migration(db:Connection,version:number):Promise<void>{const source=LEGACY_MIGRATIONS.find(value=>value.version===version);assert.ok(source);await db.exec(source.sql);}
export async function seedResponsesBinding125(db:Connection,saved:ContextCheckpoint):Promise<void>{await migration(db,125);await db.exec("insert into schema_migrations(version,applied_at) values(125,'now')");await db.run("insert into agent_submissions(conversation_id,request_id,turn_id,context_snapshot_id,schema_version,input_json) values(?1,?2,?3,?4,1,'{}')",[saved.conversation_id,id(),saved.turn_id,id()]);await db.run('insert into agent_responses_window_bindings(turn_id,window_id) values(?1,?2)',[saved.turn_id,saved.window_id]);await backfillMigrationChecksums(db);}
export const open=(path:string)=>openFixtureConnection(path);
export const migrationSql=(version:number)=>{const definition=LEGACY_MIGRATIONS.find(value=>value.version===version);assert.ok(definition);return definition.sql;};
export async function finishUser(db:Connection,saved:ContextCheckpoint,start:bigint):Promise<void>{const item=id(),events:EventPayload[]=[{type:'itemStarted',turnId:saved.turn_id,itemId:item,kind:{type:'userMessage'}},{type:'textDelta',turnId:saved.turn_id,itemId:item,text:'original evidence'},{type:'itemCompleted',turnId:saved.turn_id,itemId:item},{type:'turnFinished',turnId:saved.turn_id,outcome:'completed'}];for(const[offset,payload]of events.entries())await append(db,saved.conversation_id,start+BigInt(offset),payload);}
export async function chain(db:Connection):Promise<readonly[ContextCheckpoint,ContextCheckpoint]>{const first=await fixture(db);await install(db,first);await finishUser(db,first,1n);const second={...clone(first),window_id:id(),turn_id:id(),previous_window_id:first.window_id,source_watermark:6n};await append(db,first.conversation_id,5n,{type:'turnStarted',taskKind:'regular',turnId:second.turn_id,contextSnapshotId:id(),model:clone(second.binding.model)});await install(db,second);await finishUser(db,second,6n);return[first,second];}
export const marker=(saved:ContextCheckpoint,seq:bigint)=>AgentEvent.new(saved.conversation_id,seq,1n,id(),{type:'conversationRolledBack',turnId:saved.turn_id,userTurns:1});
export const write=(db:Connection,event:AgentEvent,batch:string)=>appendBatch(db,event.conversationId(),batch,event.seq()-1n,[event]);
export const persistence=(conversation:string,phase:string,safe_cause:string,extended?:number)=>(error:unknown)=>{if(typeof error!=='object'||error===null||!('code'in error)||error.code!=='PersistenceDiagnostic'||!('diagnostic'in error))return false;const value=error.diagnostic;return typeof value==='object'&&value!==null&&'conversation_id'in value&&value.conversation_id===conversation&&'phase'in value&&value.phase===phase&&'safe_cause'in value&&value.safe_cause===safe_cause&&(extended===undefined||'sqlite_extended_code'in value&&value.sqlite_extended_code===extended);};
export async function denyRollback(db:Connection):Promise<void> {await observeSql(db,[{action:sqlite3.TRANSACTION,argument1:'ROLLBACK',decision:'deny'}]);}

/** Rust Drop has no Result; Node final teardown reports the already fenced
 * drain while still closing known handles. Keep every other close failure. */
export async function closeFencedFixture(owner:Database, connection:Connection):Promise<void> {
  await assert.rejects(owner.close(), error=>error instanceof DataError&&error.kind==='Admission'&&error.cause instanceof Error&&'code'in error.cause&&error.cause.code==='data_recovery_required');
  assert.equal(connection.open,false,'the original physical SQL handle is closed before paired reopen');
}
