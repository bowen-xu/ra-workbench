import {sqlInteger} from '../model-contracts-original/fixture.mts';
// Original audit/context fixtures; real journal/SQL, never executed while authoring.
import type {compaction_hooks} from '@research-assistant/agent-core/context';
import {AgentEvent} from '@research-assistant/agent-core/protocol';
import {createConversation,appendBatch} from '../../../../src/agent/repository/journal.mts';
import * as windows from '../../../../src/agent/repository/context-windows.mts';
import * as audit from '../../../../src/agent/repository/compaction-hook-audit.mts';
import * as context from '../../../../src/agent/repository/compaction-hook-audit/context.mts';
import * as handlers from '../../../../src/agent/repository/compaction-hook-audit/handlers.mts';
import {id,open,migrate,migrateThrough,backfillMigrationChecksums,append,type Connection,type ContextCheckpoint} from '../repository-context-windows-original/fixture.mts';
export * from '../repository-canonical-history-original/fixture.mts';
export {windows,audit,context,handlers};export type {compaction_hooks};
export const request=(conversation_id:string):compaction_hooks.CompactionHookRequest=>({operation_id:id(),conversation_id,turn_id:id(),phase:'mid_turn',stage:'preCompact',model:{providerId:'fixture',modelId:'model',revision:'revision'}});
export async function auditFixture(path:string){const db=await open(path);await migrate(db);const conversation=id();await createConversation(db,conversation,'hook audit');const value=request(conversation),event=AgentEvent.new(conversation,1n,1n,id(),{type:'turnStarted',turnId:value.turn_id,taskKind:'regular',contextSnapshotId:id(),model:structuredClone(value.model)});await appendBatch(db,conversation,id(),0n,[event]);return{db,request:value};}
export async function checkpointFixture(db:Connection):Promise<ContextCheckpoint>{await migrateThrough(db,144);const conversation=id(),turn=id(),model={providerId:'fixture',modelId:'model',revision:null};await createConversation(db,conversation,'hook context');await append(db,conversation,0n,{type:'turnStarted',turnId:turn,taskKind:'regular',contextSnapshotId:id(),model:structuredClone(model)});return{schema_version:1,window_id:id(),conversation_id:conversation,turn_id:turn,source_watermark:1n,previous_window_id:null,binding:{model,strategy_id:'fixture.text',state_schema:1,kind:'text_summary'},credential_scope_id:null,phase:'manual',output:{kind:'text_summary',value:'summary'},retained:[],canonical_context:null};}
export async function setup(path:string){const db=await open(path),window=await checkpointFixture(db);await windows.install(db,window);await backfillMigrationChecksums(db);await migrate(db);const request:compaction_hooks.CompactionHookRequest={operation_id:window.window_id,conversation_id:window.conversation_id,turn_id:window.turn_id,phase:window.phase,model:window.binding.model,stage:'sessionStartCompact'};await audit.record(db,request,{kind:'started'},1n);return{db,request};}
export const result=():compaction_hooks.CompactionHookResult=>({outcome:'stop',additional_contexts:['  preserved\n正文','second']});
export const lastInsertId=async(db:Connection)=>sqlInteger((await db.get('select last_insert_rowid() as id'))!.id);
