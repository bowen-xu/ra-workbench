import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {LiveConversation,HistoryQuery,type WriterLease} from '@research-assistant/agent-core/conversation';
import {AgentEvent,decodeAgentEvent,encodeAgentEvent,type EventPayload} from '@research-assistant/agent-core/protocol';
import {ModelError} from '@research-assistant/agent-core/model';
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import {decodeJsonValue,encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {SqliteConversationStore} from '../../src/agent/repository/sqlite-store.mts';
import {AiError} from '../../src/ai/error.mts';
import {mapAiError} from '../../src/ai/paper-reading-shared-transport/prepared.mts';
import {ProjectionSink,type VisionStreamSink} from '../../src/ai/paper-reading-shared-transport.mts';
import {database,shared,id,stringCodec} from '../original/agent/repository-storage-original/fixture.mts';

interface RecordWire{label:string;revision:bigint}
const recordSerde=defineSerde<RecordWire>({kind:'struct',denyUnknown:true,fields:{label:{shape:{kind:'string'}},revision:{shape:{kind:'i64'}}}});
class OwnedRecord{
  #value:RecordWire;
  constructor(value:RecordWire){this.#value=value;}
  toWire():RecordWire{return {...this.#value};}
  replace(label:string):void{this.#value.label=label;}
  summary():string{return `${this.#value.label}:${this.#value.revision}`;}
}
const codec={encode:(item:OwnedRecord)=>recordSerde.encode(item.toWire()),decode:(bytes:Uint8Array)=>new OwnedRecord(recordSerde.decode(bytes))};
const revision=9007199254740993n;

test('generic live ownership retains registered class behavior and snapshots inputs before async storage',async()=>{
  const db=await database(),store=new SqliteConversationStore(shared(db),'Synthetic',codec),conversation=id(),lease:WriterLease={conversation_id:conversation,writer_id:randomUUID()};
  using live=await LiveConversation.create(store,lease);const source=new OwnedRecord({label:'frozen',revision});const appending=live.append([source]);source.replace('changed before the worker');await appending;assert.equal(await live.flush(),1n);
  const page=await store.history(new HistoryQuery(conversation,0n,10)),saved=page.items[0];assert.ok(saved instanceof OwnedRecord);assert.equal(saved.summary(),`frozen:${revision}`);assert.notEqual(saved,source);
  saved.replace('changed readback');const reread=(await store.history(new HistoryQuery(conversation,0n,10))).items[0];assert.ok(reread);assert.equal(reread.summary(),`frozen:${revision}`);
});

test('a failed owned copy does not partially append a batch',async()=>{
  const db=await database(),store=new SqliteConversationStore(shared(db),'Synthetic',stringCodec),conversation=id();using live=await LiveConversation.create(store,{conversation_id:conversation,writer_id:randomUUID()});
  const original=store.cloneItem.bind(store),failure=new Error('synthetic owned copy failed');store.cloneItem=(item:string)=>{if(item==='rejected')throw failure;return original(item);};
  await assert.rejects(live.append(['partial must not survive','rejected']),error=>error===failure);assert.equal(await live.flush(),0n);assert.deepEqual((await store.history(new HistoryQuery(conversation,0n,10))).items,[]);
});

test('typed event copies retain their private state and exact original payloads through storage',async()=>{
  const values=decodeJsonValue(readFileSync('tests/fixtures/agent-events-v1.json'));assert.ok(Array.isArray(values));const events=values.map(value=>decodeAgentEvent(encodeJsonValue(value))),first=events[0];assert.ok(first);
  const db=await database(),store=new SqliteConversationStore(shared(db),'Synthetic');using live=await LiveConversation.create(store,{conversation_id:first.conversationId(),writer_id:randomUUID()});
  const copied=store.cloneItem(first);assert.ok(copied instanceof AgentEvent);assert.notEqual(copied,first);assert.deepEqual(copied.toWire(),first.toWire());await live.append(events);assert.equal(await live.flush(),BigInt(events.length));
  const page=await store.history(new HistoryQuery(first.conversationId(),0n,100));assert.deepEqual(page.items.map(event=>event.toWire()),events.map(event=>event.toWire()));
});

test('legacy regular events retain the original omitted discriminator while compact remains explicit',()=>{
  const values=decodeJsonValue(readFileSync('tests/fixtures/agent-events-v1.json'));assert.ok(Array.isArray(values));const raw=values[0];assert.ok(raw);const regular=decodeAgentEvent(encodeJsonValue(raw)),payload=regular.payload();assert.equal(payload.type,'turnStarted');if(payload.type!=='turnStarted')return assert.fail();assert.equal(payload.taskKind,'regular');assert.deepEqual(decodeJsonValue(encodeAgentEvent(regular)),raw);
  const compact=AgentEvent.new(regular.conversationId(),regular.seq(),0n,regular.requestId(),{...payload,taskKind:'compact'}),roundtrip=decodeAgentEvent(encodeAgentEvent(compact));assert.deepEqual(roundtrip.payload(),{...payload,taskKind:'compact'});
});

test('shared AI error conversion retains the actual original model failure and rejects invented causes',()=>{
  const failure=new ModelError('HttpRateLimited',429);const mapped=mapAiError(new AiError('Model',{code:'rate_limited',cause:failure}));assert.equal(mapped.code,'Model');assert.equal(mapped.modelError,failure);assert.equal(mapped.modelError?.status,429);
  const malformed=new AiError('Model',{code:'rate_limited',cause:new Error('unrecognized cause')});assert.throws(()=>mapAiError(malformed),cause=>cause===malformed);
});

test('streaming projection consumes the public textDelta discriminator and keeps delta order',async()=>{
  const captured:unknown[][]=[];
  const sink:VisionStreamSink={defaultAssistantMessageId:()=> 'assistant',hasAssistantMessage:()=>true,emit:()=>assert.fail('unexpected terminal event'),emitAssistant:(...args)=>{captured.push(args);}};
  const projection=new ProjectionSink(sink,null),turnId=randomUUID(),itemId=randomUUID();const events:EventPayload[]=[{type:'itemStarted',turnId,itemId,kind:{type:'assistantMessage'}},{type:'textDelta',turnId,itemId,text:'你'},{type:'textDelta',turnId,itemId,text:'🙂'}];for(const event of events)await projection.emit(event);
  assert.deepEqual(captured,[['delta','assistant','你','你'],['delta','assistant','🙂','你🙂']]);
});
