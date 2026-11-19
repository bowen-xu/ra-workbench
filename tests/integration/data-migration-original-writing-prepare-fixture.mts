import {RetrievalSelection} from '../../services/core/src/agent/retrieval-context.mts';
// Original writing_prepare/tests.rs Fixture, real file bytes, grants, retrieval trace and frozen model.
import assert from 'node:assert/strict';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {mkdir,writeFile} from 'node:fs/promises';
import {openFixtureConnection} from '../../services/core/tests/original/agent/sqlite-fixture-owner.mts';
import {AgentEvent} from '@research-assistant/agent-core/protocol';
import {AppStore} from '../../services/core/src/storage/app-store.mts';
import {Database} from '../../services/core/src/data-interface/database.mts';
import {JournalCommand} from '../../services/core/src/data-interface/journal.mts';
import {WritingPrepareIntent,WritingPrepareSource} from '../../services/core/src/data-interface/sql-immediate/writing-prepare.mts';
import {intoSubmissionRequest as toWritingSubmissionRequest,PrepareRequestSerde} from '../../services/core/src/agent/writing-commands.mts';
import type {PrepareRequest} from '../../services/core/src/agent/writing-commands.mts';
import {migrate} from '../../services/core/src/storage/testing-migrations.mts';
import type {Connection} from '../../services/core/src/storage/connection.mts';
import {upgradeFilename} from './data-migration-original-upgrade-fixture.mts';
import {count,value} from './data-migration-original-fixture.mts';
export class WritingPreparationFixture {
 private constructor(readonly file:string,readonly sql:Connection,readonly db:Database,readonly store:AppStore,public intent:WritingPrepareIntent){}
 static async create(compact:boolean){const file=await upgradeFilename('prepare.sqlite3'),sql=await openFixtureConnection(file);await migrate(sql);const c=randomUUID(),m=randomUUID(),r=randomUUID(),hash=createHash('sha256').update('Frozen manuscript').digest('hex');await sql.run("insert into agent_conversations(id,title) values(?1,'Synthetic preparation')",c);await sql.run("insert into research_projects(id,title,summary,created_at) values('project','Synthetic','','now')");await sql.run("insert into manuscripts(id,project_id,title,root_path,created_at,updated_at) values(?1,'project','Synthetic','main.tex','now','now')",m);await sql.run("insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values(?1,'manuscript',?2)",c,m);await sql.run("insert into manuscript_files(manuscript_id,relative_path,file_kind,byte_size,sha256,modified_at) values(?1,'main.tex','tex',17,?2,'now')",m,hash);await sql.run("insert into agent_host_shell_grants(conversation_id,host_kind,resource_id,revision) values(?1,'manuscript',?2,'synthetic-grant')",c,m);await sql.run("insert into concept_retrieval_traces(id,paper_id,query_sha256,status,config_json,context_text,context_sha256,seed_count,edge_count,source_count,external_paper_count,created_at,expires_at) values('prepare-trace',null,?1,'previewed','{}','Frozen retrieval',?2,0,0,0,0,'now',strftime('%Y-%m-%dT%H:%M:%fZ','now','+15 minutes'))",createHash('sha256').update('references').digest('hex'),createHash('sha256').update('Frozen retrieval').digest('hex'));const db=await Database.open(sql,path.join(path.dirname(file),'data-log.sqlite')),store=await AppStore.forTestDatabase(db,path.join(path.dirname(file),'objects'));const source=path.join(store.manuscriptDirectory(),m,'source');await mkdir(source,{recursive:true});await writeFile(path.join(source,'main.tex'),'Frozen manuscript');const request:PrepareRequest={conversationId:c,requestId:r,text:compact?'/compact':'Explain',userInput:[],context:{manuscriptId:m,files:[{relativePath:'main.tex',expectedDiskSha256:hash,buffer:null,selection:null}]},resources:[],retrieval:new RetrievalSelection('prepare-trace','references'),model:{provider_id:'deepseek',model_id:'fixture-model',reasoning_effort:null,service_tier:null},sessionConfig:null,turnConfig:null};return new WritingPreparationFixture(file,sql,db,store,new WritingPrepareIntent(request,compact?0n:null));}
 get sourceFile(){return path.join(this.store.manuscriptDirectory(),this.intent.manuscript(),'source/main.tex');}
 sourceFor(intent:WritingPrepareIntent){return new WritingPrepareSource(this.store.clone(),toWritingSubmissionRequest(PrepareRequestSerde.decode(PrepareRequestSerde.encode(intent.request))),{identity:{providerId:'deepseek',modelId:'fixture-model',revision:null},reasoningEffort:null,serviceTier:null});}
 source(){return this.sourceFor(this.intent);}
 prepare(){return this.db.prepareWriting(this.intent,this.source());}
 count(table:string){return this.db.raw.run(sql=>count(sql,table));}
 trace(){return this.db.raw.run(sql=>value(sql,"select status from concept_retrieval_traces where id='prepare-trace'"));}
 proof(){return this.db.raw.run(sql=>sql.get('select fingerprint,epoch,sql_fence_position,result_json from data_sql_operation_receipts where operation_id=?1',this.intent.operation()));}
 async close(){await this.db.owner!.close(false);if(this.sql.open)await this.sql.close();}
 async reopen(){await this.close();const sql=await openFixtureConnection(this.file),db=await Database.open(sql,path.join(path.dirname(this.file),'data-log.sqlite'));return new WritingPreparationFixture(this.file,sql,db,await AppStore.forTestDatabase(db,path.join(path.dirname(this.file),'objects')),this.intent);}
}
export async function acceptWritingPending(f:WritingPreparationFixture){const c=f.intent.conversation(),r=randomUUID(),turn=randomUUID(),events=[AgentEvent.new(c,1n,0n,r,{type:'turnStarted',turnId:turn,contextSnapshotId:randomUUID(),model:{providerId:'fixture',modelId:'pending',revision:null},taskKind:'regular'}),AgentEvent.new(c,2n,0n,r,{type:'turnFinished',turnId:turn,outcome:'completed'})],accepted=await f.db.write(JournalCommand.new(c,randomUUID(),0n,events,null,1790000000000n),{});assert.equal(accepted.position,1n);}
