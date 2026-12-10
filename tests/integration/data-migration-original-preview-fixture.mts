// Original preview_prepare/tests.rs Fixture, with its real package sources, file bytes and SQL owners.
import {createHash,randomUUID} from 'node:crypto';
import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import sqlite3 from '@appthreat/sqlite3';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {UserInputSerde} from '@research-assistant/workbench-backend-sdk/agent-shapes';
import {WorkspaceContextRequestSerde} from '@research-assistant/workbench-backend-sdk/writing-context';
import type {QueueEdit} from '@research-assistant/agent-core/input-queue';
import {AppStore} from '../../services/core/src/storage/app-store.mts';
import {Database} from '../../services/core/src/data-interface/database.mts';
import type {Connection} from '../../services/core/src/storage/connection.mts';
import {migrate} from '../../services/core/src/storage/testing-migrations.mts';
import * as inputQueue from '../../services/core/src/agent/repository/input-queue.mts';
import {ResourceSerde} from '../../services/core/src/agent/context-session/sources.mts';
import type {QueuePreviewPrepareIntent,QueuePreviewPrepareSource} from '../../services/core/src/data-interface/sql-immediate/preview-prepare.mts';
import {openNoteProjectionRuntime, type NodeNoteProjectionRuntime} from '../../services/core/src/notes/catalog/node-runtime.mts';
import {upgradeFilename} from './data-migration-original-upgrade-fixture.mts';
type MutableIntent={-readonly [K in keyof QueuePreviewPrepareIntent]:QueuePreviewPrepareIntent[K]};
export class PreviewFixture {
 private constructor(readonly file:string,readonly sql:Connection,readonly db:Database,readonly store:AppStore,readonly intent:MutableIntent,readonly projection:NodeNoteProjectionRuntime){}
 static async open(file:string,intent:MutableIntent){const sql=await sqlite3.open(file),projection=await openNoteProjectionRuntime();try{await migrate(sql,projection);const db=await Database.open(sql,path.join(path.dirname(file),'data-log.sqlite'));return new PreviewFixture(file,sql,db,await AppStore.forTestDatabase(db,path.join(path.dirname(file),'objects')),intent,projection);}catch(cause){projection.close();await sql.close();throw cause;}}
 static async create(){const file=await upgradeFilename('prepare.sqlite3'),conversation=randomUUID(),manuscript=randomUUID(),input=randomUUID(),request=randomUUID(),text='Explain synthetic references🙂',userInput=[{type:'text',text,textElements:[]}],hash=createHash('sha256').update('Frozen manuscript').digest('hex'),fixture=await PreviewFixture.open(file,{conversationId:conversation,manuscriptId:manuscript,inputId:input,requestId:request,expectedQueueRevision:1n,requestJson:{inputId:input,expectedRevision:1n,submission:{conversationId:conversation,requestId:request,text,userInput,context:{manuscriptId:manuscript,files:[{relativePath:'main.tex',expectedDiskSha256:hash,buffer:null,selection:null}]},resources:[],retrieval:null,model:null,sessionConfig:null,turnConfig:null}}});await fixture.db.withGuard(async guard=>{await guard.raw.run("insert into agent_conversations(id,title) values(?1,'Synthetic ordinary prepare')",conversation);await guard.raw.run("insert into research_projects(id,title,summary,created_at) values('project','Synthetic','','now')");await guard.raw.run("insert into manuscripts(id,project_id,title,root_path,created_at,updated_at) values(?1,'project','Synthetic','main.tex','now','now')",manuscript);await guard.raw.run("insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values(?1,'manuscript',?2)",conversation,manuscript);await guard.raw.run("insert into manuscript_files(manuscript_id,relative_path,file_kind,byte_size,sha256,modified_at) values(?1,'main.tex','tex',17,?2,'now')",manuscript,hash);});const source=path.join(fixture.store.workspaceResourceDirectory(),manuscript,'source');await mkdir(source,{recursive:true});await writeFile(path.join(source,'main.tex'),'Frozen manuscript');await fixture.edit({kind:'add',input:{id:input,text,userInput:userInput.map(value=>UserInputSerde.decode(encodeJsonValue(value))),origin:null}});return fixture;}
 rawSubmission(intent:QueuePreviewPrepareIntent=this.intent){return (intent.requestJson as Record<string,JsonValue>).submission as Record<string,JsonValue>;}
 sourceFor(intent:QueuePreviewPrepareIntent):QueuePreviewPrepareSource{const raw=this.rawSubmission(intent);return {store:this.store,request:{conversationId:intent.conversationId,requestId:intent.requestId,text:String(raw.text),userInput:(raw.userInput as JsonValue[]).map(value=>UserInputSerde.decode(encodeJsonValue(value))),context:WorkspaceContextRequestSerde.decode(encodeJsonValue(raw.context)),resources:(raw.resources as JsonValue[]).map(value=>ResourceSerde.decode(encodeJsonValue(value))),retrieval:null,model:null,sessionConfig:null,turnConfig:null},model:{identity:{providerId:'fixture',modelId:'synthetic',revision:null},reasoningEffort:null,serviceTier:null}};}
 source(){return this.sourceFor(this.intent);}
 prepare(){return this.db.prepareQueuePreview(this.intent,this.source());}
 queue(){return this.db.withGuard(guard=>inputQueue.readChecked(guard.raw,this.intent.conversationId,async()=>{}));}
 async edit(edit:QueueEdit){const revision=(await this.queue()).revision();await this.db.withGuard(guard=>inputQueue.applyChecked(guard.raw,this.intent.conversationId,randomUUID(),revision,edit,async()=>{}));}
 async replaceInput(userInput:readonly JsonValue[]){const typed=userInput.map(value=>UserInputSerde.decode(encodeJsonValue(value)));await this.edit({kind:'update',id:this.intent.inputId,text:String(this.rawSubmission().text),userInput:typed});this.intent.expectedQueueRevision=(await this.queue()).revision();(this.intent.requestJson as Record<string,JsonValue>).expectedRevision=this.intent.expectedQueueRevision;this.rawSubmission().userInput=userInput;}
 observer(){return sqlite3.open(this.file);}
 async counts(db:Connection){const count=async(table:string,field:string)=>Number((await db.get(`select count(*) as count from ${table} where ${field}=?1`,this.intent.requestId))?.count);return [await count('agent_submissions','request_id'),await count('agent_input_queue_receipts','request_id'),await count('data_sql_operation_receipts','operation_id')] as const;}
 async close(){try{await this.db.owner!.close(false);await this.sql.close();}finally{this.projection.close();}}
 async reopen(){await this.close();return PreviewFixture.open(this.file,this.intent);}
}
