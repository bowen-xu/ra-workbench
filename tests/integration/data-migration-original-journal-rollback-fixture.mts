// Direct port: journal/coalescer_rollback_tests/fixture.rs.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {AgentEvent} from '@research-assistant/agent-core/protocol';
import type {ModelIdentity} from '@research-assistant/agent-core/protocol';
import type {ContextCheckpoint} from '@research-assistant/agent-core/context/checkpoint';
import type {QueueEdit} from '@research-assistant/agent-core/input-queue';
import type {WriteReceipt} from '@research-assistant/data-runtime';
import type {Database} from '../../services/core/src/data-interface/database.mts';
import type {Connection} from '../../services/core/src/storage/connection.mts';
import {AuthorizeRollback} from '../../services/core/src/data-interface/sql-immediate/types.mts';
import {JournalCommand} from '../../services/core/src/data-interface/journal.mts';
import * as contextWindows from '../../services/core/src/agent/repository/context-windows.mts';
import * as inputQueue from '../../services/core/src/agent/repository/input-queue.mts';
import {event,command,start,delta} from './data-migration-original-journal-fixture.mts';
export type OriginalReceipt=readonly [JournalCommand,WriteReceipt<bigint>];
function checkpoint(id:string,turn:string,model:ModelIdentity,watermark:bigint,previous:string|null):ContextCheckpoint{return {schema_version:1,window_id:randomUUID(),conversation_id:id,turn_id:turn,source_watermark:watermark,previous_window_id:previous,binding:{model,strategy_id:'fixture.text',state_schema:1,kind:'text_summary'},credential_scope_id:null,phase:'manual',output:{kind:'text_summary',value:'Surviving evidence'},retained:[],canonical_context:null};}
function turnStarted(id:string,seq:bigint,turn:string,model:ModelIdentity){return event(id,seq,{type:'turnStarted',taskKind:'regular',turnId:turn,contextSnapshotId:randomUUID(),model});}
function finishedUser(id:string,after:bigint,turn:string,text:string){const item=randomUUID();return [event(id,after+1n,{type:'itemStarted',turnId:turn,itemId:item,kind:{type:'userMessage'}}),delta(id,after+2n,turn,item,text),event(id,after+3n,{type:'itemCompleted',turnId:turn,itemId:item}),event(id,after+4n,{type:'turnFinished',turnId:turn,outcome:'completed'})];}
export async function setup(database:Database){const a=randomUUID(),b=randomUUID(),t1=randomUUID(),t2=randomUUID(),tb=randomUUID(),items=[randomUUID(),randomUUID()] as const,model:ModelIdentity={providerId:'fixture',modelId:'model',revision:null},originals:OriginalReceipt[]=[];
 const append=async(command:JournalCommand)=>{originals.push([command,await database.write(command,{})]);};await append(command(a,0n,[turnStarted(a,1n,t1,model)],'Completed rewrite owner'));const first=checkpoint(a,t1,model,1n,null);await database.withGuard(guard=>contextWindows.install(guard.raw,first));await append(command(a,1n,finishedUser(a,1n,t1,'first evidence'),null));await append(command(a,5n,[turnStarted(a,6n,t2,model)],null));const second=checkpoint(a,t2,model,6n,first.window_id);await database.withGuard(guard=>contextWindows.install(guard.raw,second));await append(command(a,6n,finishedUser(a,6n,t2,'second evidence'),null));await append(command(b,0n,[turnStarted(b,1n,tb,model),start(b,2n,tb,items[0]),start(b,3n,tb,items[1])],'Other pending owner'));
 const head=randomUUID(),tail=randomUUID(),edits:QueueEdit[]=[{kind:'add',input:{id:head,text:'preserved head',userInput:[],origin:null}},{kind:'add',input:{id:tail,text:'preserved tail',userInput:[],origin:null}},{kind:'pauseInput',id:tail},{kind:'prepare',id:head}];const queueRevision=await database.withGuard(async guard=>{await guard.raw.run("insert into note_pages(id,title,created_at,updated_at) values('coalescer-rollback-note','Synthetic host','now','now')");await guard.raw.run("insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values(?1,'note','coalescer-rollback-note')",a);for(const [revision,edit] of edits.entries())await inputQueue.applyChecked(guard.raw,a,randomUUID(),BigInt(revision),edit,async()=>{});return (await inputQueue.readChecked(guard.raw,a,async()=>{})).revision();});
 const authorization=new AuthorizeRollback(randomUUID(),a,{kind:'note',resourceId:'coalescer-rollback-note'}),proof=await database.authorizeRollback(authorization);assert.equal(proof.replayed,false);const marker=AgentEvent.new(a,11n,0n,authorization.operationId,{type:'conversationRolledBack',turnId:t2,userTurns:1n}),rollback=command(a,10n,[marker],null),suffix=[command(b,3n,[delta(b,4n,tb,items[0],'你\0')],null),command(b,4n,[delta(b,5n,tb,items[1],'B1')],null),command(b,5n,[delta(b,6n,tb,items[0],'🙂')],null),rollback,command(b,6n,[delta(b,7n,tb,items[1],'B2')],null)];return {a,b,first,second,head,tail,queueRevision,rollback,suffix,originals,items};}
export async function snapshot(db:Connection){return Promise.all([
 'select json_array(id,durable_count,title) from agent_conversations order by id',
 'select json_array(conversation_id,item_id,turn_id,body,last_ordinal,completed) from agent_messages order by conversation_id,item_id',
 'select json_array(conversation_id,ordinal,payload_json) from agent_journal_records order by conversation_id,ordinal',
 'select json_array(operation_id,epoch,position,hex(fingerprint),result_json) from data_operation_receipts order by position',
 'select json_array(operation_id,epoch,kind,version,hex(fingerprint),sql_fence_position,result_json) from data_sql_operation_receipts order by operation_id',
 'select json_array(conversation_id,batch_id,expected_count,result_count,payload_hash) from agent_journal_batches order by conversation_id,batch_id',
 'select json_array(conversation_id,batch_id,operation_id) from data_journal_operation_ids order by conversation_id,batch_id',
 'select json_array(materialized_position,coalesce_text) from data_runtime_state cross join data_projection_control',
 'select json_array(conversation_id,window_id) from agent_active_context_windows order by conversation_id',
 'select json_array(id,conversation_id,turn_id,source_watermark,previous_window_id,schema_version,checkpoint_json) from agent_context_checkpoints order by id',
 'select json_array(conversation_id,revision,snapshot_json) from agent_input_queues order by conversation_id',
 'select json_array(conversation_id,window_id) from agent_compact_session_start order by conversation_id',
 'select json_array(conversation_id,turn_id,rollback_ordinal) from agent_rolled_back_turns order by conversation_id,turn_id',
 'select json_array(request_id,conversation_id,resource_kind,resource_id) from agent_rollback_authority order by request_id',
 ].map(async query=>(await db.all(query)).map(row=>String(Object.values(row)[0]))));}
