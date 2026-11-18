/** Original benchmark/verification.rs: complete canonical/history and exact operation replay. */
import assert from'node:assert/strict';import{createHash}from'node:crypto';
import{AgentEvent,ConversationProjection,decodeAgentEvent,encodeAgentEvent,type ItemKind,type AssistantMessagePhase,type CanonicalItemSource}from'@research-assistant/agent-core/protocol';
import{decodeJsonValue}from'@research-assistant/workbench-backend-sdk/json-wire';
import type{Connection}from'../../../services/core/src/storage/connection.mts';
import{payloadHash}from'../../../services/core/src/agent/repository/journal.mts';
import{rows,scalar}from'./reasoning-fixture.mts';
import type{Dataset,Job,Mutation}from'./benchmark-scenario.mts';
import type{Target}from'./benchmark-workload.mts';
export interface Facts{events:bigint;event_sha256:string;text_sha256:string;terminal_turns:number;canonical_items:number;}
interface Message{conversation:string;turn:string;role:string;completed:boolean;}
interface Tool{conversation:string;ordinal:bigint;turn:string;kind:ItemKind;phase:AssistantMessagePhase|null;source:CanonicalItemSource|null;}
function messageRole(kind:ItemKind):string|null{switch(kind.type){case'userMessage':return'userMessage';case'assistantMessage':return'assistantMessage';case'reasoningSummary':return'reasoningSummary';default:return null;}}
const entries=<T>(map:Map<string,T>)=>[...map.entries()].sort(([a],[b])=>Buffer.compare(Buffer.from(a),Buffer.from(b)));
export class Prefix{
 readonly counts=new Map<string,bigint>();readonly bodies=new Map<string,string>();private readonly messages=new Map<string,Message>();private readonly tools=new Map<string,Tool>();
 accept(m:Mutation):void{
  this.counts.set(m.conversation,m.expected+1n);const p=m.event.payload();
  switch(p.type){
   case'itemStarted':{this.bodies.set(p.itemId,'');const role=messageRole(p.kind);assert.notEqual(role,null,'synthetic streamed items use the production message-body store');this.messages.set(p.itemId,{conversation:m.conversation,turn:p.turnId,role:role!,completed:false});break;}
   case'textDelta':{const body=this.bodies.get(p.itemId);assert.notEqual(body,undefined);this.bodies.set(p.itemId,body!+p.text);break;}
   case'itemAccepted':{this.bodies.set(p.itemId,p.text);const role=messageRole(p.kind);if(role!==null)this.messages.set(p.itemId,{conversation:m.conversation,turn:p.turnId,role,completed:true});else if(p.kind.type==='toolCall'||p.kind.type==='toolResult')this.tools.set(p.itemId,{conversation:m.conversation,ordinal:m.expected,turn:p.turnId,kind:p.kind,phase:p.phase,source:p.source});else assert.fail('add an explicit production storage verifier before benchmarking another canonical kind');break;}
  }
 }
 async verify(db:Connection):Promise<void>{
  for(const[c,count]of entries(this.counts))assert.equal(BigInt(await scalar(db,'select durable_count from agent_conversations where id=?1',[c])),count);
  for(const[item,body]of entries(this.bodies)){
   const message=this.messages.get(item);
   if(message){const actual=(await rows(db,'select body,turn_id,role,completed from agent_messages where conversation_id=?1 and item_id=?2',[message.conversation,item]))[0];assert.equal(actual[0],body);assert.equal(actual[1],message.turn);assert.equal(actual[2],message.role);assert.equal(BigInt(actual[3])!==0n,message.completed);}
   else{const tool=this.tools.get(item);assert.ok(tool,'every expected body has a production storage contract');await verifyTool(db,item,body,tool);}
  }
 }
}
async function verifyTool(db:Connection,item:string,body:string,tool:Tool):Promise<void>{
 const raw=String(await scalar(db,'select payload_json from agent_journal_records where conversation_id=?1 and ordinal=?2',[tool.conversation,tool.ordinal])),event=decodeAgentEvent(Buffer.from(raw));
 assert.equal(event.conversationId(),tool.conversation);assert.equal(event.seq(),tool.ordinal+1n);const p=event.payload();assert.equal(p.type,'itemAccepted','tool canonical text must remain in its real journal record');if(p.type!=='itemAccepted')assert.fail('tool canonical text must remain in its real journal record');
 assert.equal(p.turnId,tool.turn);assert.equal(p.itemId,item);assert.deepEqual(p.kind,tool.kind);assert.equal(p.text,body);assert.equal(p.phase,tool.phase);assert.deepEqual(p.source,tool.source);
 assert.equal(BigInt(await scalar(db,'select count(*) from agent_messages where conversation_id=?1 and item_id=?2',[tool.conversation,item])),0n);
}
function hashEvent(hash:ReturnType<typeof createHash>,event:AgentEvent):void{const bytes=encodeAgentEvent(event),length=Buffer.alloc(8);length.writeBigUInt64LE(BigInt(bytes.length));hash.update(length);hash.update(bytes);}
export async function verify(db:Connection,data:Dataset):Promise<Facts>{
 const prefix=new Prefix();for(const m of[...data.setup,...data.measured])prefix.accept(m);await prefix.verify(db);
 const eventsHash=createHash('sha256'),textHash=createHash('sha256');let events=0n,terminals=0,canonical=0;
 for(const conversation of data.conversations){
  const actual=(await rows(db,'select payload_json from agent_items where conversation_id=?1 order by ordinal',[conversation])).map(row=>decodeAgentEvent(Buffer.from(String(row[0]))));
  const expected=[...data.setup,...data.measured].filter(m=>m.conversation===conversation).map(m=>m.event),projection=ConversationProjection.new(conversation);assert.equal(actual.length,expected.length);
  for(let index=0;index<actual.length;index++){assert.deepEqual(encodeAgentEvent(actual[index]),encodeAgentEvent(expected[index]));projection.apply(actual[index]);hashEvent(eventsHash,actual[index]);events++;}
  assert.equal(projection.activeTurn(),null);
  for(const turnId of projection.turnOrder()){const turn=projection.turn(turnId);assert.ok(turn);assert.equal(turn.outcome,'completed');terminals++;assert.ok([...turn.attempts.values()].every(attempt=>attempt.outcome!==null));for(const item of turn.items.values()){assert.ok(item.completed);if(item.accepted)canonical++;}}
 }
 for(const[item,body]of entries(prefix.bodies)){textHash.update(item);textHash.update(body);}
 return{events,event_sha256:eventsHash.digest('hex'),text_sha256:textHash.digest('hex'),terminal_turns:terminals,canonical_items:canonical};
}
export interface Ack{conversation:string;batch:string;operation:string|null;position:bigint|null;result:bigint;replayed:boolean|null;}
export interface Ledger{job:Job;setup_acknowledgements:Ack[];acknowledgements:Ack[];facts:Facts;}
export async function verifyOriginal(target:Target,data:Dataset,ledger:Ledger):Promise<void>{
 assert.equal(ledger.acknowledgements.length,data.measured.length);assert.equal(ledger.setup_acknowledgements.length,data.setup.length);const changes=await target.sql(db=>scalar(db,'select total_changes()'));
 const mutations=[...data.setup,...data.measured],acks=[...ledger.setup_acknowledgements,...ledger.acknowledgements];
 for(let index=0;index<mutations.length;index++){
  const mutation=mutations[index],ack=acks[index];assert.equal(ack.conversation,mutation.conversation);assert.equal(ack.batch,mutation.batch);
  if(ack.operation!==null)await target.sql(async db=>{const[position,result,fingerprint]=(await rows(db,'select position,result_json,fingerprint from data_operation_receipts where operation_id=?1',[ack.operation]))[0];assert.equal(BigInt(position),ack.position);assert.equal(decodeJsonValue(Buffer.from(String(result))),ack.result);assert.ok(fingerprint instanceof Uint8Array);assert.equal(fingerprint.length,32);});
  else await target.sql(async db=>{const[expected,result,hash]=(await rows(db,'select expected_count,result_count,payload_hash from agent_journal_batches where conversation_id=?1 and batch_id=?2',[ack.conversation,ack.batch]))[0];assert.equal(BigInt(expected),mutation.expected);assert.equal(BigInt(result),ack.result);assert.equal(hash,payloadHash([mutation.event]));});
  const replay=await target.append(mutation,ledger.job.mode);assert.equal(replay.operation,ack.operation);assert.equal(replay.position,ack.position);assert.equal(replay.result,ack.result);if(ack.operation!==null){assert.equal(ack.replayed,false);assert.equal(replay.replayed,true);}
 }
 assert.equal(await target.sql(db=>scalar(db,'select total_changes()')),changes);
}
export function expected(data:Dataset):Facts{
 const eventHash=createHash('sha256'),textHash=createHash('sha256'),prefix=new Prefix();let events=0n,terminals=0,canonical=0;for(const m of[...data.setup,...data.measured])prefix.accept(m);
 for(const c of data.conversations){const projection=ConversationProjection.new(c);for(const m of[...data.setup,...data.measured].filter(m=>m.conversation===c)){projection.apply(m.event);hashEvent(eventHash,m.event);events++;}assert.equal(projection.activeTurn(),null);for(const turnId of projection.turnOrder()){const turn=projection.turn(turnId);assert.ok(turn);assert.equal(turn.outcome,'completed');terminals++;canonical+=[...turn.items.values()].filter(item=>item.accepted).length;}}
 for(const[item,body]of entries(prefix.bodies)){textHash.update(item);textHash.update(body);}return{events,event_sha256:eventHash.digest('hex'),text_sha256:textHash.digest('hex'),terminal_turns:terminals,canonical_items:canonical};
}
