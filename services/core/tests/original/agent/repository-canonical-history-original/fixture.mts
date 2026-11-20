import {sqlInteger} from '../model-contracts-original/fixture.mts';
// Original canonical/context/fragment helpers; all SQL uses the real migrated owner.
import assert from 'node:assert/strict';
import {AgentEvent,type EventPayload} from '@research-assistant/agent-core/protocol';
import {HistoryQuery} from '@research-assistant/agent-core/conversation';
import {createConversation,readHistory,appendBatch} from '../../../../src/agent/repository/journal.mts';
import {readOrCreate} from '../../../../src/agent/repository/context-windows/identity.mts';
import {LEGACY_MIGRATIONS} from '../../../../src/storage/migrations.mts';
import type {Connection} from '../../../../src/storage/connection.mts';
import type {FragmentBatch} from '../../../../src/agent/repository/context-fragments.mts';
import {id,raw} from '../repository-storage-original/fixture.mts';
import {append,migrate,migrateThrough,backfillMigrationChecksums,v7} from '../repository-context-windows-original/fixture.mts';
export * from '../repository-context-windows-original/fixture.mts';
export {createConversation,readHistory,appendBatch,HistoryQuery};
export {lease,stringCodec,shared} from '../repository-storage-original/fixture.mts';
export const uuid=(n:number)=>'00000000-0000-0000-0000-'+n.toString(16).padStart(12,'0');
export const event=(conversation:string,seq:bigint,payload:EventPayload,time=1n)=>AgentEvent.new(conversation,seq,time,uuid(3),payload);
export const item=(conversation:string,seq:bigint,itemId:string,text:string)=>event(conversation,seq,{type:'itemAccepted',turnId:uuid(2),itemId,kind:{type:'assistantMessage'},text,phase:'finalAnswer',source:{attemptId:uuid(4),ordinal:0,providerItemId:'native-1',providerDataJson:'{"version":1,"opaque":"fixture"}'}});
export const history=(db:Connection,conversation:string,offset=0n,limit=500)=>readHistory(db,new HistoryQuery(conversation,offset,limit));
export async function assertCanonicalStorage(db:Connection,conversation:string,slices:bigint):Promise<void>{const row=(await db.get("select sum(json_extract(payload_json,'$.payload.type')='storedTextSlice') as slices,\n            sum(json_extract(payload_json,'$.payload.type')='storedItemAccepted'\n                and json_type(payload_json,'$.payload.text') is null) as accepted,\n            sum(json_extract(payload_json,'$.payload.type') in ('textDelta','itemAccepted')) as old\n         from agent_journal_records where conversation_id=?1",[conversation]))!;assert.deepEqual([sqlInteger(row.slices),sqlInteger(row.accepted),sqlInteger(row.old)],[slices,1n,0n]);assert.equal(sqlInteger((await db.get('select count(*) as n from pragma_foreign_key_check'))!.n),0n);}
export const migrationChecksums=(db:Connection)=>db.all('select version,sha256 from migration_checksums where version<=205 order by version');
export async function through133(db:Connection):Promise<void>{for(const definition of LEGACY_MIGRATIONS){if(definition.version<127||definition.version>133)continue;if(definition.foreignKeysDisabled)await db.exec('pragma foreign_keys=off');await db.exec('BEGIN DEFERRED');try{await db.exec(definition.sql);await db.run("insert into schema_migrations(version,applied_at) values(?1,'now')",[definition.version]);await db.exec('COMMIT');}finally{if(db.inTransaction)await db.exec('ROLLBACK');}if(definition.foreignKeysDisabled)await db.exec('pragma foreign_keys=on');}await backfillMigrationChecksums(db);}
export async function fragmentSetupOn(db:Connection):Promise<{db:Connection;batch:FragmentBatch}>{await migrateThrough(db,144);const conversation_id=id(),turn_id=id();await createConversation(db,conversation_id,'fixture');await append(db,conversation_id,0n,{type:'turnStarted',turnId:turn_id,taskKind:'regular',contextSnapshotId:id(),model:{providerId:'fixture',modelId:'model',revision:null}});await backfillMigrationChecksums(db);await migrate(db);const window=(await readOrCreate(db,conversation_id,v7())).current,user=id(),anchor=id(),payloads:EventPayload[]=[{type:'itemStarted',turnId:turn_id,itemId:user,kind:{type:'userMessage'}},{type:'textDelta',turnId:turn_id,itemId:user,text:'original research input'},{type:'itemCompleted',turnId:turn_id,itemId:user},{type:'itemStarted',turnId:turn_id,itemId:anchor,kind:{type:'assistantMessage'}},{type:'textDelta',turnId:turn_id,itemId:anchor,text:'answer'},{type:'itemCompleted',turnId:turn_id,itemId:anchor}];for(const[offset,payload]of payloads.entries())await append(db,conversation_id,1n+BigInt(offset),payload);return{db,batch:{conversation_id,window_id:window,boundary_seq:7n,turn_id,anchor_item_id:anchor,fragments:['remaining 0','save progress']}};}
export async function fragmentSetup(){return fragmentSetupOn(await raw());}
