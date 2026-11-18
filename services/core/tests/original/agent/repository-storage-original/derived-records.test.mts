// Original repository/{compactions,projection,git_workspaces}.rs inline tests.
import test from 'node:test';import assert from 'node:assert/strict';
import {AgentEvent,encodeAgentEvent,type EventPayload} from '@research-assistant/agent-core/protocol';
import * as compactions from '../../../../src/agent/repository/compactions.mts';
import {readTurnOutcome} from '../../../../src/agent/repository/projection.mts';
import * as workspaces from '../../../../src/agent/repository/git-workspaces.mts';
import {raw,database,id,count,kind} from './fixture.mts';
const projection=()=>({original_message_count:4n,retained_message_count:2n,omitted_message_count:2n,original_bytes:40n,retained_bytes:20n,history_sha256:'a'.repeat(64),summary_input:'old'});
test('persists_projection_without_promoting_summary_to_history',async()=>{
 const db=await database(99),conversation=id();await db.run("insert into agent_conversations(id,title) values(?1,'c')",[conversation]);const record:compactions.Record={id:id(),conversation_id:conversation,turn_id:id(),projection:projection(),summary_text:'derived',state:'summarized'};await compactions.insert(db,record);assert.deepEqual(await compactions.read(db,conversation,record.id),record);assert.equal(await count(db,'agent_items'),0n);
});
test('rejects_summary_state_mismatches',async()=>{
 const db=await database(99),conversation=id();await db.run("insert into agent_conversations(id,title) values(?1,'c')",[conversation]);
 for(const [state,summary_text]of [['summarized',null],['summarized','  '],['projected','derived'],['failed','derived']] as const){const record:compactions.Record={id:id(),conversation_id:conversation,turn_id:id(),projection:projection(),summary_text,state};await assert.rejects(compactions.insert(db,record),kind('Invalid'));}
});
test('reads_outcome_from_the_core_projection',async()=>{
 const connection=await raw();await connection.exec('create table agent_items(conversation_id text not null, ordinal integer not null, payload_json text not null);');const conversation=id(),turn=id(),request=id(),model={providerId:'fixture',modelId:'fixture-v1',revision:null};const payloads:EventPayload[]=[{type:'turnStarted',taskKind:'regular',turnId:turn,contextSnapshotId:id(),model},{type:'phaseChanged',turnId:turn,phase:'runningModel'},{type:'turnFinished',turnId:turn,outcome:'completed'}];
 for(const [index,payload]of payloads.entries()){const event=AgentEvent.new(conversation,BigInt(index+1),1n,request,payload);await connection.run('insert into agent_items(conversation_id,ordinal,payload_json) values(?1,?2,?3)',[conversation,index,new TextDecoder().decode(encodeAgentEvent(event))]);}assert.equal(await readTurnOutcome(connection,conversation,turn),'completed');
});
test('lifecycle_is_idempotent_but_does_not_hide_unknown_ids',async()=>{
 const db=await raw();await db.exec("create table agent_git_workspaces(id text primary key, manuscript_id text not null, repository_root text not null, worktree_path text not null unique, revision text not null, state text not null, created_at text not null default 'now', released_at text);");const manuscript=id(),record:workspaces.Record={id:id(),manuscript_id:manuscript,repository_root:'/repo',worktree_path:'/worktree',revision:'HEAD',state:'active'};
 await db.exec('BEGIN DEFERRED');await workspaces.insertIn(db,record);await db.exec('COMMIT');assert.deepEqual(await workspaces.read(db,manuscript,record.id),record);await db.exec('BEGIN DEFERRED');await workspaces.releaseIn(db,record.id);await workspaces.releaseIn(db,record.id);await db.exec('COMMIT');assert.equal((await workspaces.read(db,manuscript,record.id))!.state,'released');await db.exec('BEGIN DEFERRED');try{await assert.rejects(workspaces.releaseIn(db,id()),kind('Conflict'));}finally{await db.exec('ROLLBACK');}
});
