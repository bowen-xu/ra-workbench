// Direct port: queued_compaction/tests.rs Fixture, including original queue/history CAS and terminal helpers.
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import path from 'node:path';
import {mkdir,writeFile} from 'node:fs/promises';
import sqlite3 from '@appthreat/sqlite3';
import {AgentEvent} from '@research-assistant/agent-core/protocol';
import type {EventPayload,TurnOutcome} from '@research-assistant/agent-core/protocol';
import type {SubmissionRecord} from '@research-assistant/agent-core/submission';
import type {QueueEdit} from '@research-assistant/agent-core/input-queue';
import {AppStore} from '../../services/core/src/storage/app-store.mts';
import {Database} from '../../services/core/src/data-interface/database.mts';
import {JournalCommand} from '../../services/core/src/data-interface/journal.mts';
import * as inputQueue from '../../services/core/src/agent/repository/input-queue.mts';
import * as queue from '../../services/core/src/agent/repository/input-queue/queued-compaction.mts';
import type {Connection} from '../../services/core/src/storage/connection.mts';
import {migrate} from '../../services/core/src/storage/testing-migrations.mts';
import {upgradeFilename} from './data-migration-original-upgrade-fixture.mts';
import {openNoteProjectionRuntime, type NodeNoteProjectionRuntime} from '../../services/core/src/notes/catalog/node-runtime.mts';
import {WorkerConnection} from '../../services/core/src/storage/native-sqlite/worker-connection.mts';
import {sqliteLibraryResource} from '../../services/core/src/app/sqlite-library-resource.mts';
export const manuscriptHash=createHash('sha256').update('Frozen manuscript').digest('hex');
export function compactState(read:queue.QueuedCompactionRead|null){assert.equal(read?.kind,'Compact');return read!.value;}
export class CompactionFixture {
 private constructor(readonly file:string,readonly sql:Connection,readonly db:Database,readonly store:AppStore,readonly conversation:string,readonly manuscript:string,readonly input:string,readonly projection:NodeNoteProjectionRuntime){}
 static async create(){const file=await upgradeFilename('queue.sqlite3'),libraryPath=sqliteLibraryResource(process.platform,process.env.RESEARCH_ASSISTANT_SQLITE_LIBRARY),sql=await WorkerConnection.open(file,{libraryPath}),projection=await openNoteProjectionRuntime();await migrate(sql,projection);const conversation=randomUUID(),manuscript=randomUUID(),input=randomUUID();await sql.run("insert into agent_conversations(id,title) values(?1,'Synthetic compact')",conversation);await sql.run("insert into research_projects(id,title,summary,created_at) values('project','Synthetic','','now')");await sql.run("insert into manuscripts(id,project_id,title,root_path,created_at,updated_at) values(?1,'project','Synthetic','main.tex','now','now')",manuscript);await sql.run("insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values(?1,'manuscript',?2)",conversation,manuscript);await sql.run("insert into manuscript_files(manuscript_id,relative_path,file_kind,byte_size,sha256,modified_at) values(?1,'main.tex','tex',17,?2,'now')",manuscript,manuscriptHash);const db=await Database.open(sql,path.join(path.dirname(file),'data-log.sqlite')),store=await AppStore.forTestDatabase(db,path.join(path.dirname(file),'objects')),source=path.join(store.workspaceResourceDirectory(),manuscript,'source');await mkdir(source,{recursive:true});await writeFile(path.join(source,'main.tex'),'Frozen manuscript');const f=new CompactionFixture(file,sql,db,store,conversation,manuscript,input,projection);await f.edit({kind:'add',input:{id:input,text:'/compact',userInput:[],origin:null}});return f;}
 get root(){return path.dirname(this.file);}
 get sourceFile(){return path.join(this.store.workspaceResourceDirectory(),this.manuscript,'source/main.tex');}
 async intent(request:string,previous:string|null):Promise<queue.PrepareIntent>{const q=await this.q(),w=await this.db.withGuard(async guard=>BigInt(String((await guard.raw.get('select durable_count from agent_conversations where id=?1',this.conversation))!.durable_count)));return {conversationId:this.conversation,manuscriptId:this.manuscript,inputId:this.input,requestId:request,expectedQueueRevision:q.revision(),expectedRevision:w,previousRequestId:previous,requestJson:{inputId:this.input,expectedQueueRevision:q.revision(),previousRequestId:previous,submission:{conversationId:this.conversation,requestId:request,text:'/compact',userInput:[],context:{manuscriptId:this.manuscript,files:[{relativePath:'main.tex',expectedDiskSha256:manuscriptHash,buffer:null,selection:null}]},resources:[],retrieval:null,model:null},expectedRevision:w}};}
 source(command:queue.PrepareIntent):queue.PrepareSource{return {store:this.store.clone(),request:{conversationId:this.conversation,requestId:command.requestId,text:'/compact',userInput:[],context:{manuscriptId:this.manuscript,files:[{relativePath:'main.tex',expectedDiskSha256:manuscriptHash,buffer:null,selection:null}]},resources:[],retrieval:null,model:null,sessionConfig:null,turnConfig:null},model:{identity:{providerId:'fixture',modelId:'synthetic',revision:null},reasoningEffort:null,serviceTier:null}};}
 prepare(command:queue.PrepareIntent){return this.db.prepareQueuedCompaction(command,this.source(command));}
 q(){return this.db.withGuard(guard=>inputQueue.readChecked(guard.raw,this.conversation,async()=>{}));}
 async edit(edit:QueueEdit){const revision=(await this.q()).revision();await this.db.withGuard(guard=>inputQueue.applyChecked(guard.raw,this.conversation,randomUUID(),revision,edit,async()=>{}));}
 read(request:string|null){return this.db.readQueuedCompaction({conversationId:this.conversation,manuscriptId:this.manuscript,inputId:this.input,requestId:request});}
 async settle(command:queue.PrepareIntent):Promise<queue.SettleIntent>{return {operationId:randomUUID(),conversationId:this.conversation,manuscriptId:this.manuscript,inputId:this.input,requestId:command.requestId,expectedQueueRevision:(await this.q()).revision(),claimRevision:command.expectedQueueRevision};}
 async events(record:SubmissionRecord,payloads:readonly EventPayload[]){const count=await this.db.withGuard(async guard=>BigInt(String((await guard.raw.get('select durable_count from agent_conversations where id=?1',this.conversation))!.durable_count))),events=payloads.map((payload,n)=>AgentEvent.new(this.conversation,count+BigInt(n)+1n,0n,record.request_id,payload));await this.db.write(JournalCommand.new(this.conversation,randomUUID(),count,events,null,1790000000000n),{mode:'immediate'});}
 terminal(state:queue.QueuedCompactionState,outcome:TurnOutcome){const record=state.record;return this.events(record,[{type:'turnStarted',taskKind:'compact',turnId:record.turn_id,contextSnapshotId:record.context_snapshot_id,model:record.input.model},{type:'turnFinished',turnId:record.turn_id,outcome}]);}
 async assertNoPreparation(request:string){const observer=await sqlite3.open(this.file);try{for(const [table,field] of [['agent_submissions','request_id'],['agent_input_queue_receipts','request_id'],['agent_compaction_preparations','request_id'],['data_sql_operation_receipts','operation_id']])assert.equal(Number(Object.values((await observer.get(`select count(*) from ${table} where ${field}=?1`,request))!)[0]),0,table);}finally{await observer.close();}}
 async close(){await this.db.owner!.close(false);await this.sql.close();this.projection.close();}
 async reopen(){await this.close();const libraryPath=sqliteLibraryResource(process.platform,process.env.RESEARCH_ASSISTANT_SQLITE_LIBRARY),sql=await WorkerConnection.open(this.file,{libraryPath}),projection=await openNoteProjectionRuntime();await migrate(sql,projection);const db=await Database.open(sql,path.join(this.root,'data-log.sqlite'));return new CompactionFixture(this.file,sql,db,await AppStore.forTestDatabase(db,path.join(this.root,'objects')),this.conversation,this.manuscript,this.input,projection);}
}
