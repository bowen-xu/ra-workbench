// Direct port of data_interface/journal/tests.rs helpers, with real SQLite and SqlProjector.
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {openFixtureConnection} from '../../services/core/tests/original/agent/sqlite-fixture-owner.mts';
import {AgentEvent} from '@research-assistant/agent-core/protocol';
import type {EventPayload} from '@research-assistant/agent-core/protocol';
import {HistoryQuery} from '@research-assistant/agent-core/conversation';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {Accepted} from '@research-assistant/data-runtime';
import type {Connection} from '../../services/core/src/storage/connection.mts';
import {AsyncMutex} from '../../services/core/src/storage/synchronization.mts';
import {migrate} from '../../services/core/src/storage/testing-migrations.mts';
import {SqlProjector,JournalCommand} from '../../services/core/src/data-interface/journal.mts';
import {readHistory} from '../../services/core/src/agent/repository/journal.mts';
export const ACCEPTED_AT=1790000000123n;
export async function journalFixture(){const sql=await openFixtureConnection();await migrate(sql);const epoch=randomUUID();await sql.run("insert into data_runtime_state values(1,1,?1,0,'ready')",epoch);const raw=new AsyncMutex(sql);return {sql,raw,epoch,projector:new SqlProjector(raw)};}
export function event(id:string,seq:bigint,payload:EventPayload){return AgentEvent.new(id,seq,0n,'00000000-0000-0000-0000-00000000002a',payload);}
export function command(id:string,expected:bigint,events:readonly AgentEvent[],title:string|null){return JournalCommand.new(id,randomUUID(),expected,events,title,ACCEPTED_AT);}
export function accepted(projector:SqlProjector,epoch:string,position:bigint,command:JournalCommand):Accepted<JournalCommand,bigint>{return {epoch,position,operationId:JournalCommand.operation(command),fingerprint:createHash('sha256').update(encodeJsonValue(projector.commandValue(command))).digest('hex'),result:JournalCommand.resultCount(command),command};}
export function start(id:string,seq:bigint,turn:string,item:string){return event(id,seq,{type:'itemStarted',turnId:turn,itemId:item,kind:{type:'assistantMessage'}});}
export function delta(id:string,seq:bigint,turn:string,item:string,text:string){return event(id,seq,{type:'textDelta',turnId:turn,itemId:item,text});}
export async function countBodies(db:Connection){await db.exec('create table body_updates(n integer primary key,conversation text,item text,body text,last_ordinal integer);create trigger count_body_updates after update of body on agent_messages begin insert into body_updates(conversation,item,body,last_ordinal) values(new.conversation_id,new.item_id,new.body,new.last_ordinal);end;');}
export async function message(db:Connection,id:string,item:string){const row=await db.get('select body,last_ordinal,completed from agent_messages where conversation_id=?1 and item_id=?2',id,item);return [row?.body,BigInt(String(row?.last_ordinal)),Number(row?.completed)===1] as const;}
export async function assertHistory(db:Connection,records:readonly Accepted<JournalCommand,bigint>[],ids:readonly string[]){for(const id of ids){const expected=records.filter(record=>record.command.conversation_id===id).flatMap(record=>record.command.events);const history=await readHistory<AgentEvent>(db,HistoryQuery.new(id,0n,500));assert.deepEqual(history.items.map(event=>event.toWire()),expected.map(event=>event.toWire()));}}
