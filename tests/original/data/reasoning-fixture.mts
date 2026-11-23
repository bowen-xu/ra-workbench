/** Original storage_reasoning_tests.rs helpers, using real journals and SQL. */
import assert from'node:assert/strict';import{randomUUID}from'node:crypto';import{mkdir,mkdtemp}from'node:fs/promises';import path from'node:path';import{fileURLToPath}from'node:url';import sqlite3 from'@appthreat/sqlite3';
import{encodeJsonValue}from'@research-assistant/workbench-backend-sdk/json-wire';import type{JsonValue}from'@research-assistant/workbench-backend-sdk/json-wire';
import{AgentEvent,encodeAgentEvent,EventPayloadSerde,ItemKindSerde,type EventPayload,type ItemKind}from'@research-assistant/agent-core/protocol';
import{HistoryQuery}from'@research-assistant/agent-core/conversation';
import{JournalCommand}from'../../../services/core/src/data-interface/journal.mts';import{Database}from'../../../services/core/src/data-interface/database.mts';
import type{Connection}from'../../../services/core/src/storage/connection.mts';import{migrate}from'../../../services/core/src/storage/testing-migrations.mts';import{applyMigration}from'../../../services/core/src/storage/migration-execution.mts';
import{openNoteProjectionRuntime}from'../../../services/core/src/notes/catalog/node-runtime.mts';
import*as journal from'../../../services/core/src/agent/repository/journal.mts';import{SqliteConversationCatalog}from'../../../services/core/src/agent/repository/catalog.mts';
import{migrateThrough}from'../../integration/data-migration-original-fixture.mts';
export{migrateThrough,journal,applyMigration};
export const OLD_BODY='旧🙂\0\n保真';export type ReceiptRow=readonly[string,string,bigint,Uint8Array,string];
export const len=(text:string):number=>Buffer.byteLength(text);
export function payload(value:JsonValue):EventPayload{return EventPayloadSerde.decode(encodeJsonValue(value));}
export function summaryKind(parts:JsonValue):ItemKind{return ItemKindSerde.decode(encodeJsonValue({type:'reasoningSummary',parts}));}
export function part(index:string,start:number,length:number):JsonValue{return{index,startByte:BigInt(start),lenByte:BigInt(length)};}
export function delta(turn:string,item:string,index:string,text:string):EventPayload{return payload({type:'reasoningSummaryDelta',turnId:turn,itemId:item,summaryIndex:index,text});}
export function added(turn:string,item:string,index:string):EventPayload{return payload({type:'reasoningSummaryPartAdded',turnId:turn,itemId:item,summaryIndex:index});}
export function accepted(turn:string,item:string,text:string,parts:JsonValue):EventPayload{return{type:'itemAccepted',turnId:turn,itemId:item,kind:summaryKind(parts),text,phase:null,source:null};}
export function events(id:string,after:bigint,payloads:readonly EventPayload[]):AgentEvent[]{return payloads.map((payload,index)=>AgentEvent.new(id,after+BigInt(index)+1n,0n,'00000000-0000-0000-0000-00000000002a',payload));}
export async function write(database:Database,id:string,after:bigint,payloads:readonly EventPayload[],title:string|null,mode:'immediate'|'automatic'):Promise<AgentEvent[]>{const values=events(id,after,payloads);await database.write(JournalCommand.new(id,randomUUID(),after,values,title,1790000000000n),{mode});return values;}
export async function history(sql:Connection,id:string):Promise<AgentEvent[]>{return(await journal.readHistory(sql,HistoryQuery.new(id,0n,500))).items;}
export function assertEvents(actual:readonly AgentEvent[],expected:readonly AgentEvent[]):void{assert.equal(actual.length,expected.length);for(let i=0;i<actual.length;i++)assert.deepEqual(encodeAgentEvent(actual[i]),encodeAgentEvent(expected[i]),`event ${i}`);}
export async function rootDir():Promise<string>{const root=fileURLToPath(new URL('../../../.tmp/stages-3/original-data/reasoning/',import.meta.url));await mkdir(root,{recursive:true});return mkdtemp(path.join(root,'case-'));}
export async function openLogged(root:string):Promise<Database>{const sql=await sqlite3.open(path.join(root,'research-assistant.sqlite3')),projection=await openNoteProjectionRuntime();try{await migrate(sql,projection);const database=await Database.open(sql,path.join(root,'data-log')),close=database.close.bind(database);database.shutdown=async()=>{try{await close();}finally{projection.close();}};return database;}catch(cause){projection.close();await sql.close().catch(()=>{});throw cause;}}
/** Original tuple ordinals, via the driver's real bounded array-row API. */
export async function rows(sql:Connection,text:string,params:readonly unknown[]=[]):Promise<unknown[][]>{const statement=await sql.prepare(text);try{return statement.allSync(params,{rowMode:'array'});}finally{await statement.finalize();}}
export async function scalar(sql:Connection,text:string,params:readonly unknown[]=[]):Promise<unknown>{const result=await rows(sql,text,params);assert.ok(result.length>0);return result[0][0];}
export async function physical(sql:Connection,id:string):Promise<readonly(readonly[bigint,string])[]>{return(await rows(sql,'select ordinal,payload_json from agent_journal_records where conversation_id=?1 order by ordinal',[id])).map(row=>[BigInt(row[0]),String(row[1])]);}
export async function receipts(sql:Connection):Promise<ReceiptRow[]>{return(await rows(sql,'select operation_id,epoch,position,fingerprint,result_json from data_operation_receipts order by position')).map(row=>{assert.ok(row[3] instanceof Uint8Array);return[String(row[0]),String(row[1]),BigInt(row[2]),row[3],String(row[4])];});}
export async function assertFk(sql:Connection):Promise<void>{assert.equal(BigInt(await scalar(sql,'pragma foreign_keys')),1n);assert.equal((await rows(sql,'pragma foreign_key_check')).length,0);}
export async function search(database:Database,term:string){return new SqliteConversationCatalog(database).search({term,scope:{internal:false,binding:null,archived:false,limit:10,before:null}});}
