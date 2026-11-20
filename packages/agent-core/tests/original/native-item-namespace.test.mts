// Original native_item_history/namespace.rs at Workbench c54f796.
import assert from 'node:assert/strict';import {test} from 'node:test';import {readFileSync} from 'node:fs';
import {ToolCallIntentSerde,parseToolCall,validateCompletedModelItem,ModelError,reconstructHistory} from '@research-assistant/agent-core/model';
import type {ToolCallIntent,ModelMessage} from '@research-assistant/agent-core/model';
import {AgentEvent,ConversationProjection,NativeItemData,MAX_NATIVE_ITEM_BYTES,AgentEventSerde} from '@research-assistant/agent-core/protocol';
import type {EventPayload} from '@research-assistant/agent-core/protocol';
import {checkpoint,accounting} from '@research-assistant/agent-core/context';
import {ConversationExport,ConversationExportSerde} from '@research-assistant/agent-core/conversation';
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import {decodeJsonValue,encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {native,complete,done,assembler,uuid} from './native-item-fixture.mts';
const intent=(namespace:string|null):ToolCallIntent=>({callId:'call',name:'research_list_sources',rawArgumentsJson:'{',namespace});
const code=(expected:string)=>(error:unknown)=>error instanceof ModelError&&error.code===expected;
test('namespace_missing_and_null_keep_legacy_bytes_but_empty_is_a_distinct_fact',()=>{
 const legacy={callId:'call',name:'research_list_sources',rawArgumentsJson:'{'},absent=ToolCallIntentSerde.decode(encodeJsonValue(legacy));assert.deepEqual(decodeJsonValue(ToolCallIntentSerde.encode(absent)),legacy);assert.deepEqual(ToolCallIntentSerde.decode(encodeJsonValue({...legacy,namespace:null})),absent);const empty=ToolCallIntentSerde.decode(encodeJsonValue({...legacy,namespace:''}));assert.equal(empty.namespace,'');assert.throws(()=>parseToolCall(empty));assert.throws(()=>parseToolCall(absent));
});
test('done_checkpoint_request_and_estimator_preserve_namespace_without_a_short_name_cap',()=>{
 const estimate=(namespace:string|null)=>{const item=complete({type:'toolCall',...intent(namespace)},null),stream=assembler(),event=done(item);stream.push(event);assert.deepEqual(stream.completedItem(event),item);stream.push({kind:'completed',reason:'toolCalls',endTurn:null});const response=stream.finish();assert.deepEqual(response.output,[item.normalized]);assert.deepEqual(response.toolCalls,[intent(namespace)]);const messages:ModelMessage[]=[{kind:'canonicalOutput',item},{kind:'toolResult',callId:'call',content:'unsupported',isError:true}],restored=checkpoint.restoreMessages(checkpoint.storeMessages(messages),()=>null);assert.deepEqual(restored,messages);const tokens=new accounting.Utf8JsonTokenEstimator().estimate(restored,[]);assert.notEqual(tokens,null);return tokens??0n;};
 assert.ok(estimate('')>estimate(null));assert.ok(estimate('命名🦀'.repeat(100))>estimate('foreign::'));
});
test('shared_namespace_golden_replays_and_exports_the_same_complete_facts',()=>{
 const bytes=readFileSync(new URL('../../../../tests/fixtures/agent-tool-namespace-v1.json',import.meta.url)),codec=defineSerde<readonly ReturnType<AgentEvent['toWire']>[]>({kind:'array',item:AgentEventSerde.shape}),wire=codec.decode(bytes),events=wire.map(AgentEvent.fromWire);assert.deepEqual(decodeJsonValue(codec.encode(wire)),decodeJsonValue(bytes));
 const projection=new ConversationProjection(uuid(1));for(const event of events)projection.apply(event);const history=reconstructHistory(projection),namespaces=history.flatMap(message=>message.kind==='canonicalOutput'&&message.item.normalized?.type==='toolCall'?[message.item.normalized.namespace]:[]);assert.deepEqual(namespaces,['foreign::','','命名🦀'.repeat(100)]);
 const exported=ConversationExport.fromProjection({id:uuid(1),title:'Namespace facts',internal:false,archived:false,durable_count:BigInt(events.length),created_at:'2026-10-26T00:00:00.000Z',updated_at:'2026-10-26T00:00:00.000Z'},projection),value=decodeJsonValue(ConversationExportSerde.encode(exported)) as {turns:readonly{items:readonly{kind:Record<string,unknown>}[]}[]};
 for(const [index,namespace] of namespaces.entries()){const kind=value.turns[0]?.items[index*2]?.kind;assert.equal(kind?.namespace,namespace);assert.equal(kind===undefined?true:Object.hasOwn(kind,'providerCallId'),false);}
});
test('namespace_stays_inside_existing_item_response_and_event_metadata_budgets',()=>{
 assert.throws(()=>validateCompletedModelItem(complete({type:'toolCall',...intent('n'.repeat(MAX_NATIVE_ITEM_BYTES))},null)),code('BudgetExceeded'));
 const stream=assembler();stream.push(done(complete({type:'toolCall',...intent('n'.repeat(MAX_NATIVE_ITEM_BYTES/2))},null)));assert.throws(()=>stream.push(done(complete({type:'toolCall',...intent('n'.repeat(MAX_NATIVE_ITEM_BYTES/2)),callId:'next'},null))),code('BudgetExceeded'));
 const payload:EventPayload={type:'itemAccepted',turnId:uuid(2),itemId:uuid(10),kind:{type:'toolCall',callId:uuid(20),name:'read',providerCallId:null,namespace:'n'.repeat(MAX_NATIVE_ITEM_BYTES)},text:'{',phase:null,source:null};assert.throws(()=>AgentEvent.new(uuid(1),1n,0n,uuid(4),payload));
 const combinedNative={...native('function_call','fc'),data:{padding:'n'.repeat(MAX_NATIVE_ITEM_BYTES-700)}};assert.doesNotThrow(()=>NativeItemData.fromWire(combinedNative).validate());assert.throws(()=>validateCompletedModelItem(complete({type:'toolCall',...intent('n'.repeat(1024))},combinedNative)),code('BudgetExceeded'));
});
