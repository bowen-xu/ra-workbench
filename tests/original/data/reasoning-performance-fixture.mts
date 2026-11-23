/** Original acceptance-statement VM profile and all history/metadata helpers. */
import assert from'node:assert/strict';import{randomUUID,createHash}from'node:crypto';import sqlite3 from'@appthreat/sqlite3';import{performance}from'node:perf_hooks';
import{AgentEvent,encodeAgentEvent,type EventPayload}from'@research-assistant/agent-core/protocol';import{HistoryQuery}from'@research-assistant/agent-core/conversation';
import{encodeJsonValue,encodeCanonicalJsonValue}from'@research-assistant/workbench-backend-sdk/json-wire';import{DEBUG_ASSERTIONS}from'../../../services/core/src/app/development-build.mts';
import type{Connection}from'../../../services/core/src/storage/connection.mts';import{backfillMigrationChecksums}from'../../../services/core/src/storage/integrity.mts';
import{openNoteProjectionRuntime}from'../../../services/core/src/notes/catalog/node-runtime.mts';
import{accepted,delta,part,summaryKind,events,physical,rows,scalar,migrateThrough,journal,assertEvents}from'./reasoning-fixture.mts';
export async function append(sql:Connection,id:string,values:readonly AgentEvent[]):Promise<void>{let count=BigInt(await scalar(sql,'select durable_count from agent_conversations where id=?1',[id]));for(let offset=0;offset<values.length;offset+=500)count=await journal.appendBatch(sql,id,randomUUID(),count,values.slice(offset,offset+500));}
export async function profileHistory(sql:Connection,id:string):Promise<AgentEvent[]>{
 await sql.exec('begin');try{const values:AgentEvent[]=[];let offset=0n,durableCount:bigint|null=null;
  for(;;){const page=await journal.readHistoryIn(sql,HistoryQuery.new(id,offset,500));const total=durableCount??page.durable_count;durableCount=total;assert.equal(page.durable_count,total,'profile history watermark changed');for(let index=0;index<page.items.length;index++)assert.equal(page.items[index].seq(),offset+BigInt(index)+1n);values.push(...page.items);const end=BigInt(values.length);if(page.next_offset!==null){assert.equal(page.next_offset,end,'profile history cursor skipped events');assert.ok(page.next_offset>offset&&page.next_offset<total,'invalid profile history cursor');offset=page.next_offset;}else{assert.equal(end,total,'profile history ended before its watermark');break;}}
  return values;
 }finally{await sql.exec('rollback');}
}
export type MetadataRow=readonly[string,string,bigint,string,bigint,bigint];
export interface Sample{schema:number;parts:number;bytes:number;steps:bigint;elapsedMs:number;engine:string;logical:Uint8Array;physical:Uint8Array;slices:number;metadata:MetadataRow[]}
export interface ProfileIdentity{conversation:string;turn:string;item:string}
export async function sample(partCount:number,targetSchema:number,identity:ProfileIdentity):Promise<Sample>{
 const sql=await sqlite3.open(':memory:'),projection=await openNoteProjectionRuntime();await migrateThrough(sql,targetSchema,projection);assert.equal(Number(await scalar(sql,'select max(version) from schema_migrations')),targetSchema);
 const{id,turn,item}={id:identity.conversation,turn:identity.turn,item:identity.item};await journal.createConversation(sql,id,'slice scaling');
 const prefix:EventPayload[]=[{type:'itemStarted',turnId:turn,itemId:item,kind:summaryKind([])},...Array.from({length:partCount},(_,i)=>delta(turn,item,String(i),'x'))];
 const expected=events(id,0n,prefix);await append(sql,id,expected);const parts=Array.from({length:partCount},(_,i)=>part(String(i),i,1));
 const terminal=events(id,BigInt(expected.length),[accepted(turn,item,'x'.repeat(partCount),parts)]).pop();assert.ok(terminal);const encoded=Buffer.from(encodeAgentEvent(terminal)).toString('utf8'),engine=String(await scalar(sql,'select sqlite_version()'));
 await sql.exec('begin');let steps:bigint,elapsedMs:number;
 try{
  const statement=await sql.prepare('insert into agent_items(conversation_id,ordinal,schema_version,payload_json) values(?1,?2,1,?3)');
  try{statement.status(sqlite3.STMTSTATUS_VM_STEP,true);const start=performance.now();await statement.run([id,BigInt(expected.length),encoded]);elapsedMs=performance.now()-start;steps=BigInt(statement.status(sqlite3.STMTSTATUS_VM_STEP));}finally{await statement.finalize();}
  await sql.run('update agent_conversations set durable_count=?2 where id=?1',[id,terminal.seq()]);await sql.exec('commit');
 }catch(error){await sql.exec('rollback');throw error;}
 expected.push(terminal);const actual=await profileHistory(sql,id);assert.equal(actual.length,expected.length,`schema=${targetSchema}, parts=${partCount}: profile history length`);
 const difference=actual.findIndex((event,index)=>!Buffer.from(encodeAgentEvent(event)).equals(Buffer.from(encodeAgentEvent(expected[index]))));assert.equal(difference,-1,`schema=${targetSchema}, parts=${partCount}: first differing event=${difference}`);
 const logical=createHash('sha256').update(encodeJsonValue(actual.map(event=>event.toWire()))).digest(),physicalHash=createHash('sha256').update(encodeJsonValue(await physical(sql,id))).digest();
 const slices=Number(await scalar(sql,"select count(*) from agent_journal_records where json_extract(payload_json,'$.payload.type')='storedReasoningSlice'"));assert.equal(slices,partCount);const partsMetadata=await metadata(sql);assert.ok(partsMetadata);assert.equal(partsMetadata.length,partCount);
 projection.close();await sql.close();return{schema:targetSchema,parts:partCount,bytes:Buffer.byteLength(encoded),steps,elapsedMs,engine,logical,physical:physicalHash,slices,metadata:partsMetadata};
}
export function reportSample(s:Sample,round:number):void{console.error(Buffer.from(encodeCanonicalJsonValue({kind:'reasoningSliceProfile',engine:s.engine,targetSchema:BigInt(s.schema),parts:BigInt(s.parts),canonicalBytes:BigInt(s.bytes),vmSteps:s.steps,trigger_us:BigInt(Math.trunc(s.elapsedMs*1000)),round:BigInt(round),debugAssertions:DEBUG_ASSERTIONS,measurement:'acceptance statement and triggers; excludes prepare and commit I/O'})).toString('utf8'));}
export function edgePayloads(turn:string):EventPayload[]{
 const assistant=randomUUID(),summary=randomUUID(),replaced=randomUUID(),empty=randomUUID();
 return[{type:'itemStarted',turnId:turn,itemId:assistant,kind:{type:'assistantMessage'}},{type:'textDelta',turnId:turn,itemId:assistant,text:'旧🙂\0'},{type:'itemAccepted',turnId:turn,itemId:assistant,kind:{type:'assistantMessage'},text:'旧🙂\0',phase:null,source:null},
  {type:'itemStarted',turnId:turn,itemId:summary,kind:summaryKind([])},delta(turn,summary,'0','你\0'),delta(turn,summary,'1','tail'),delta(turn,summary,'0','🙂'),accepted(turn,summary,'你\0🙂tail',[part('0',0,8),part('1',8,4)]),
  {type:'itemStarted',turnId:turn,itemId:replaced,kind:summaryKind([])},delta(turn,replaced,'-1','same'),delta(turn,replaced,'-1','wrong'),accepted(turn,replaced,'samefixed',[part('-1',0,9)]),
  {type:'itemStarted',turnId:turn,itemId:empty,kind:summaryKind([])},delta(turn,empty,'9007199254740993','discard'),accepted(turn,empty,'',[]),accepted(turn,randomUUID(),'done',[part('9223372036854775807',0,4)])];
}
export async function sql208():Promise<Connection>{const sql=await sqlite3.open(':memory:'),projection=await openNoteProjectionRuntime();await migrateThrough(sql,208,projection);await backfillMigrationChecksums(sql);return sql;}
export async function metadata(sql:Connection):Promise<MetadataRow[]|null>{const exists=Number(await scalar(sql,"select exists(select 1 from sqlite_schema where name='agent_reasoning_parts')"));return exists===0?null:(await rows(sql,'select conversation_id,item_id,part_ordinal,summary_index,start_byte,len_byte from agent_reasoning_parts order by conversation_id,item_id,part_ordinal')).map(row=>[String(row[0]),String(row[1]),BigInt(row[2]),String(row[3]),BigInt(row[4]),BigInt(row[5])]);}
export function schema(sql:Connection):Promise<unknown[][]>{return rows(sql,'select type,name,tbl_name,sql from sqlite_schema order by type,name');}
