/** Full original rollback search ledger and read/assert helpers. */
import assert from'node:assert/strict';import{randomUUID}from'node:crypto';import{readFile}from'node:fs/promises';
import{AgentEvent,decodeAgentEvent,encodeAgentEvent,ConversationProjection,type EventPayload}from'@research-assistant/agent-core/protocol';import{HistoryQuery}from'@research-assistant/agent-core/conversation';
import{decodeJsonValue,encodeJsonValue}from'@research-assistant/workbench-backend-sdk/json-wire';
import{parse,stringify}from'../../../services/core/src/runtime/uuid.mts';import{JournalCommand}from'../../../services/core/src/data-interface/journal.mts';import type{Database}from'../../../services/core/src/data-interface/database.mts';
import type{Connection}from'../../../services/core/src/storage/connection.mts';import{SqliteConversationCatalog}from'../../../services/core/src/agent/repository/catalog.mts';import*as journal from'../../../services/core/src/agent/repository/journal.mts';
import{summaryKind,part,rows as sqlRows,openLogged}from'./reasoning-fixture.mts';
export{openLogged as open};export const TITLE='retained-title-only';export const SUMMARY_ITEM=30100n;
export function uuid(value:number|bigint):string{let raw=BigInt(value);const data=new Uint8Array(16);for(let index=15;index>=0;index--){data[index]=Number(raw&255n);raw>>=8n;}return stringify(data);}
function valueOf(id:string):bigint{return parse(id).reduce((n,b)=>(n<<8n)|BigInt(b),0n);}
export interface Ledger{id:string;events:AgentEvent[];firstMarker:number;secondMarker:number}
export async function ledger():Promise<Ledger>{
 const source=decodeJsonValue(await readFile(new URL('../../fixtures/agent-rollback-events-v1.json',import.meta.url)));assert.ok(Array.isArray(source));
 const exported=source.map(value=>decodeAgentEvent(encodeJsonValue(value)));assert.ok(exported.length>0);const id=exported[0].conversationId(),projection=ConversationProjection.new(id),events:AgentEvent[]=[],markers:bigint[]=[];
 const emit=(payload:EventPayload):void=>{const event=AgentEvent.new(id,BigInt(events.length)+1n,123n,uuid(4),payload);projection.apply(event);events.push(event);};
 for(const event of exported){
  const original=event.payload();if(original.type==='turnFinished'&&original.turnId===uuid(30)){
   emit({type:'itemAccepted',turnId:uuid(30),itemId:uuid(30101),kind:'assistantMessage',text:'removed-assistant-needle',phase:null,source:null});
   const first='removed-summary-needle🙂\0',second='separate-public-part';emit({type:'itemAccepted',turnId:uuid(30),itemId:uuid(SUMMARY_ITEM),kind:summaryKind([part('0',0,Buffer.byteLength(first)),part('1',Buffer.byteLength(first),Buffer.byteLength(second))]),text:first+second,phase:null,source:null});
  }
  const payload:EventPayload=original.type==='textDelta'?{...original,text:`${original.text} ${original.turnId===uuid(10)?'surviving-user-needle':original.turnId===uuid(30)?'removed-steer-needle':'new-user-needle'}`}:structuredClone(original);
  const firstUserDelta=payload.type==='textDelta'&&payload.turnId===uuid(10),compact=payload.type==='turnStarted'&&payload.taskKind==='compact'?payload.turnId:null,marker=payload.type==='conversationRolledBack';emit(payload);
  if(firstUserDelta)for(let i=0;i<510;i++)emit({type:'textDelta',turnId:uuid(10),itemId:uuid(10000),text:'.'});
  if(compact!==null){const item=uuid(valueOf(compact)*1000n+99n);emit({type:'itemStarted',turnId:compact,itemId:item,kind:'contextCompaction'});emit({type:'itemCompleted',turnId:compact,itemId:item});}
  if(marker)markers.push(event.seq());
 }
 const positions=events.flatMap((event,index)=>event.payload().type==='conversationRolledBack'?[index]:[]);assert.equal(markers.length,2);assert.ok(events.length>500);assert.deepEqual(projection.turnOrder(),[uuid(50)]);
 return{id,events,firstMarker:positions[0],secondMarker:positions[1]};
}
export async function seedBinding(sql:Connection,id:string){
 await sql.run("insert into note_pages(id,title,created_at,updated_at) values('rollback-search-note','search fixture','now','now')");await sql.run('insert into agent_conversations(id,title) values(?1,?2)',[id,TITLE]);
 await sql.run("insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values(?1,'note','rollback-search-note')",[id]);return{kind:'note',resourceId:'rollback-search-note'};
}
export async function authorize(database:Database,id:string):Promise<Parameters<Database['authorizeRollback']>[0]>{const binding=await database.withGuard(guard=>seedBinding(guard.raw,id)),command={operationId:uuid(4),conversationId:id,binding};await database.authorizeRollback(command);return command;}
export async function append(database:Database,values:readonly AgentEvent[],mode:'immediate'|'automatic'):Promise<JournalCommand[]>{
 const commands:JournalCommand[]=[];let cursor=0;
 while(cursor<values.length){let end:number;
  if(values[cursor].payload().type==='conversationRolledBack')end=cursor+1;
  else{const relative=values.slice(cursor,cursor+500).findIndex(event=>event.payload().type==='conversationRolledBack');end=relative<0?Math.min(cursor+500,values.length):cursor+relative;}
  const command=JournalCommand.new(values[cursor].conversationId(),randomUUID(),values[cursor].seq()-1n,values.slice(cursor,end),null,123n);await database.write(command,{mode});commands.push(command);cursor=end;
 }return commands;
}
export async function history(sql:Connection,id:string):Promise<AgentEvent[]>{
 await sql.exec('begin');try{const events:AgentEvent[]=[];let offset=0n,watermark:bigint|null=null;
  for(;;){const page=await journal.readHistoryIn(sql,HistoryQuery.new(id,offset,500n)),total=watermark??page.durableCount;watermark=total;assert.equal(page.durableCount,total);for(let index=0;index<page.items.length;index++)assert.equal(page.items[index].seq(),offset+BigInt(index)+1n);events.push(...page.items);
   if(page.nextOffset!==null){assert.equal(page.nextOffset,BigInt(events.length));assert.ok(page.nextOffset>offset&&page.nextOffset<total);offset=page.nextOffset;}else{assert.equal(BigInt(events.length),total);break;}}
  await sql.exec('commit');return events;
 }catch(error){await sql.exec('rollback');throw error;}
}
export async function assertHistory(sql:Connection,id:string,expected:readonly AgentEvent[]):Promise<void>{const actual=await history(sql,id);assert.equal(actual.length,expected.length,'full history length');const difference=actual.findIndex((one,index)=>!Buffer.from(encodeAgentEvent(one)).equals(Buffer.from(encodeAgentEvent(expected[index]))));assert.equal(difference,-1,`first differing logical event: ${difference}`);}
export async function rows(sql:Connection,query:string,id:string):Promise<string[]>{return(await sqlRows(sql,query,[id])).map(row=>String(row[0]));}
export async function preserved(sql:Connection,id:string):Promise<string[][]>{return Promise.all([
 'select json_array(ordinal,schema_version,payload_json) from agent_journal_records where conversation_id=?1 order by ordinal',
 'select json_array(item_id,turn_id,role,body,completed,start_ordinal,last_ordinal) from agent_messages where conversation_id=?1 order by item_id',
 'select json_array(item_id,part_ordinal,summary_index,start_byte,len_byte) from agent_reasoning_parts where conversation_id=?1 order by item_id,part_ordinal',
 'select json_array(batch_id,expected_count,result_count,payload_hash) from agent_journal_batches where conversation_id=?1 order by batch_id',
 ].map(query=>rows(sql,query,id)));}
export function assertPreserved(before:readonly(readonly string[])[],after:readonly(readonly string[])[]):void{assert.equal(before.length,after.length);for(let table=0;table<before.length;table++)assert.ok(before[table].every(row=>after[table].includes(row)),`stored table ${table} lost or rewrote a pre-existing row`);}
export function hidden(sql:Connection,id:string):Promise<string[]>{return rows(sql,'select turn_id from agent_rolled_back_turns where conversation_id=?1 order by turn_id',id);}
export function search(database:Database,term:string){return new SqliteConversationCatalog(database).search({term,scope:{internal:false,binding:null,archived:false,limit:10n,before:null}});}
export async function assertOnlyNew(database:Database):Promise<void>{for(const term of['surviving-user-needle','removed-steer-needle','removed-assistant-needle','removed-summary-needle','separate-public-part'])assert.equal((await search(database,term)).hits.length,0,term);const fresh=await search(database,'new-user-needle');assert.equal(fresh.hits.length,1);assert.equal(fresh.hits[0].turn_id,uuid(50));const title=await search(database,TITLE);assert.equal(title.hits.length,1);assert.equal(title.hits[0].item_id,null);}
