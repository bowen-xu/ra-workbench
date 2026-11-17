// Direct port: preview_cancel/tests.rs Fixture. The ordinary preview uses its original business owner.
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import sqlite3 from '@appthreat/sqlite3';
import type {Connection} from '../../services/core/src/storage/connection.mts';
import type {SubmissionInput,SubmissionRecord} from '@research-assistant/agent-core/submission';
import {Database} from '../../services/core/src/data-interface/database.mts';
import type {CancelPreviewIntent} from '../../services/core/src/data-interface/sql-immediate/preview-cancel.mts';
import {migrate} from '../../services/core/src/storage/testing-migrations.mts';
import * as inputQueue from '../../services/core/src/agent/repository/input-queue.mts';
import {upgradeFilename} from './data-migration-original-upgrade-fixture.mts';
export class CancelFixture {
 private constructor(readonly file:string,readonly sql:Connection,readonly db:Database,readonly intent:CancelPreviewIntent,readonly record:SubmissionRecord){}
 static async create(){const file=await upgradeFilename('cancel.sqlite3'),sql=await sqlite3.open(file);await migrate(sql);const conversation=randomUUID(),manuscript=randomUUID(),input=randomUUID(),preview=randomUUID();await sql.run("insert into agent_conversations(id,title) values(?1,'Synthetic ordinary preview')",conversation);await sql.run("insert into research_projects(id,title,summary,created_at) values('project','Synthetic','','now')");await sql.run("insert into manuscripts(id,project_id,title,root_path,created_at,updated_at) values(?1,'project','Synthetic','main.tex','now','now')",manuscript);await sql.run("insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values(?1,'manuscript',?2)",conversation,manuscript);const text='retained ordinary input🙂',userInput=[{type:'text' as const,text,textElements:[]}];await inputQueue.applyChecked(sql,conversation,randomUUID(),0n,{kind:'add',input:{id:input,text,userInput,origin:{kind:'manuscript',resourceId:manuscript}}},async()=>{});const inputValue:SubmissionInput={remoteCompactionV2:null,text,userInput,skillInstructions:[],model:{providerId:'fixture',modelId:'synthetic',revision:null},reasoningEffort:null,serviceTier:null,context:[{sourceId:'synthetic-source',kind:'manuscript',resourceId:'main.tex',revision:'synthetic-v1',anchor:'{"manuscriptId":"'+manuscript+'"}',text:'Frozen synthetic manuscript'}],instructions:[],instructionConfigs:[],skills:[]};const [record]=await inputQueue.preparePreviewChecked(sql,conversation,preview,1n,input,inputValue,async()=>{}),db=await Database.open(sql,path.join(path.dirname(file),'data-log.sqlite'));return new CancelFixture(file,sql,db,{conversationId:conversation,manuscriptId:manuscript,requestId:randomUUID(),expectedQueueRevision:2n,inputId:input,previewRequestId:preview},record);}
 queue(){return this.db.withGuard(guard=>inputQueue.readChecked(guard.raw,this.intent.conversationId,async()=>{}));}
 observer(){return sqlite3.open(this.file);}
 async count(db:Connection){return [Number((await db.get('select count(*) as count from agent_input_queue_receipts where request_id=?1',this.intent.requestId))?.count),Number((await db.get('select count(*) as count from data_sql_operation_receipts where operation_id=?1',this.intent.requestId))?.count)] as const;}
 legacyCancel(){const c=this.intent;return this.db.withGuard(guard=>inputQueue.cancelPreviewChecked(guard.raw,c.conversationId,c.requestId,c.expectedQueueRevision,c.inputId,c.previewRequestId,async()=>{}));}
 async nextPreview(){const c=this.intent,revision=(await this.queue()).revision();return this.db.withGuard(async guard=>{const resumed=await inputQueue.applyChecked(guard.raw,c.conversationId,randomUUID(),revision,{kind:'resume'},async()=>{}),newer=randomUUID(),[,queue]=await inputQueue.preparePreviewChecked(guard.raw,c.conversationId,newer,resumed.revision(),c.inputId,this.record.input,async()=>{});return [newer,queue] as const;});}
 async close(){await this.db.owner!.close(false);await this.sql.close();}
 async reopen(){await this.close();const sql=await sqlite3.open(this.file);await migrate(sql);return new CancelFixture(this.file,sql,await Database.open(sql,path.join(path.dirname(this.file),'data-log.sqlite')),this.intent,this.record);}
}
