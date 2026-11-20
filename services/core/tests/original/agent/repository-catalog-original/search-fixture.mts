import {sqlText} from './fixture.mts';
import type {ConversationSearchQuery} from '@research-assistant/agent-core/conversation';
import {sqlInteger} from '../model-contracts-original/fixture.mts';
// Original catalog/search_tests.rs exact visible/invisible message seed and queries.
import assert from 'node:assert/strict';import {AgentEvent,type EventPayload,encodeAgentEvent} from '@research-assistant/agent-core/protocol';
import {raw,fixed,id,createConversation,appendBatch,migrateThrough,type Connection} from './fixture.mts';
export * from './fixture.mts';export {migrate} from '../../../../src/storage/testing-migrations.mts';
import {LEGACY_MIGRATIONS} from '../../../../src/storage/migrations.mts';
export const migration85=()=>{const source=LEGACY_MIGRATIONS.find(m=>m.version===85);assert.ok(source);return source.sql;};
export const eventJson=(event:AgentEvent)=>new TextDecoder().decode(encodeAgentEvent(event));
export async function database(version:number){const db=await raw();await migrateThrough(db,version);return db;}
export async function write(db:Connection,n:number,after:bigint,payloads:EventPayload[]){return appendBatch(db,fixed(n),id(),after,payloads.map((payload,index)=>AgentEvent.new(fixed(n),after+BigInt(index+1),0n,fixed(900),payload)));}
export async function seed(db:Connection,n:number){await createConversation(db,fixed(n),'Conversation');return write(db,n,0n,[
 {type:'turnStarted',taskKind:'regular',turnId:fixed(2),contextSnapshotId:fixed(3),model:{providerId:'private-provider-needle',modelId:'fixture',revision:null}},
 {type:'itemStarted',turnId:fixed(2),itemId:fixed(10),kind:{type:'userMessage'}},
 {type:'textDelta',turnId:fixed(2),itemId:fixed(10),text:'第一段🙂跨片'},
 {type:'textDelta',turnId:fixed(2),itemId:fixed(10),text:'段 Evidence 100%_ [x]'},
 {type:'itemCompleted',turnId:fixed(2),itemId:fixed(10)},
 {type:'itemStarted',turnId:fixed(2),itemId:fixed(11),kind:{type:'toolCall',callId:fixed(12),name:'tool-only-needle',providerCallId:null,namespace:null}},
 {type:'textDelta',turnId:fixed(2),itemId:fixed(11),text:'private-argument-needle'},
 {type:'itemCompleted',turnId:fixed(2),itemId:fixed(11)},
 {type:'itemStarted',turnId:fixed(2),itemId:fixed(13),kind:{type:'toolResult',callId:fixed(12),isError:null}},
 {type:'textDelta',turnId:fixed(2),itemId:fixed(13),text:'private-result-needle'},
 {type:'itemCompleted',turnId:fixed(2),itemId:fixed(13)},
 {type:'itemStarted',turnId:fixed(2),itemId:fixed(14),kind:{type:'assistantMessage'}},
 {type:'textDelta',turnId:fixed(2),itemId:fixed(14),text:'Saved partial response'},
 ]);}
export const searchQuery=(term:string):ConversationSearchQuery=>({term,scope:{internal:false,binding:null,archived:false,limit:10,before:null}});
export async function rows(db:Connection){return(await db.all('select item_id, body, completed, last_ordinal from agent_search_messages order by conversation_id, start_ordinal')).map(r=>[sqlText(r.item_id),sqlText(r.body),Boolean(r.completed),sqlInteger(r.last_ordinal)] as const);}
