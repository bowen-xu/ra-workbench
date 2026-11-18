// Direct port: core/data_interface/sql_immediate/steering_handoff_history_tests.rs.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import sqlite3 from '@appthreat/sqlite3';
import {AgentEvent,encodeAgentEvent} from '@research-assistant/agent-core/protocol';
import type {EventPayload} from '@research-assistant/agent-core/protocol';
import type {SteeringInput} from '@research-assistant/agent-core/steering';
import {history} from '../../services/core/src/data-interface/sql-immediate/steering-handoff.mts';
test('history_requires_complete_matching_events_and_reports_storage_failure',async()=>{
 const db=await sqlite3.open(':memory:');await db.exec('create table agent_items(conversation_id text,ordinal integer,payload_json text)');
 const input: SteeringInput={scope:{conversation_id:randomUUID(),turn_id:randomUUID()},input_id:randomUUID(),text:'frozen input',user_input:[],skill_instructions:[]};
 assert.equal(await history(db,input),'unconfirmed');
 const append=async(ordinal: bigint,payload: EventPayload)=>{const event=AgentEvent.new(input.scope.conversation_id,ordinal,0n,randomUUID(),payload);await db.run('insert into agent_items values(?1,?2,?3)',input.scope.conversation_id,ordinal,Buffer.from(encodeAgentEvent(event)).toString());};
 await append(1n,{type:'itemStarted',turnId:input.scope.turn_id,itemId:input.input_id,kind:{type:'userMessage'}});assert.equal(await history(db,input),'incompleteOrConflicting');
 await append(2n,{type:'textDelta',turnId:input.scope.turn_id,itemId:input.input_id,text:input.text});await append(3n,{type:'itemCompleted',turnId:input.scope.turn_id,itemId:input.input_id});assert.equal(await history(db,input),'confirmed');
 assert.equal(await history(db,{...input,text:'different'}),'incompleteOrConflicting');assert.equal(await history(db,{...input,scope:{...input.scope,turn_id:randomUUID()}}),'incompleteOrConflicting');await db.exec('drop table agent_items');await assert.rejects(history(db,input));await db.close();
});
