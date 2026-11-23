// Direct port: child_submission_write_tests.rs fixture/cleanup, shared real Core owner.
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import sqlite3 from '@appthreat/sqlite3';
import {childSubmissionRequestId} from '@research-assistant/agent-core/conversation';
import {SubmissionInputSerde} from '@research-assistant/agent-core/submission';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {Database} from '../../services/core/src/data-interface/database.mts';
import {ChildSubmissionIntent} from '../../services/core/src/data-interface/sql-immediate/child-submission-write.mts';
import {ChildCleanupIntent} from '../../services/core/src/data-interface/sql-immediate/child-cleanup.mts';
import {rawUuidBytes,uuidV5} from '../../services/core/src/data-interface/operation-identity.mts';
import {migrate} from '../../services/core/src/storage/testing-migrations.mts';
import type {Connection} from '../../services/core/src/storage/connection.mts';
import {upgradeFilename} from './data-migration-original-upgrade-fixture.mts';
export class ChildFixture {
 private constructor(readonly file:string,readonly sql:Connection,readonly db:Database,readonly intent:ChildSubmissionIntent){}
 static async create(){const file=await upgradeFilename('data.sqlite3'),sql=await sqlite3.open(file);await migrate(sql);const parent=randomUUID(),child=randomUUID();await sql.run("insert into note_pages(id,title,created_at,updated_at) values('fixture','fixture','now','now')");for(const id of [parent,child]){await sql.run("insert into agent_conversations(id,title) values(?1,'fixture')",id);await sql.run("insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values(?1,'note','fixture')",id);}await sql.close();const input=SubmissionInputSerde.decode(encodeJsonValue({remoteCompactionV2:null,text:'synthetic',userInput:[],skillInstructions:[],model:{providerId:'fixture',modelId:'test',revision:null},reasoningEffort:null,serviceTier:null,context:[],instructions:[],instructionConfigs:[],skills:[]})),intent=new ChildSubmissionIntent(parent,child,childSubmissionRequestId(child),{kind:'note',resourceId:'fixture'},input);return ChildFixture.open(file,intent);}
 static async open(file:string,intent:ChildSubmissionIntent){const sql=await sqlite3.open(file),db=await Database.open(sql,path.join(path.dirname(file),'data-log.sqlite'));return new ChildFixture(file,sql,db,intent);}
 cleanup(){const phase=Buffer.concat([Buffer.from('agent.child.cleanup.archive:v1:'),rawUuidBytes(this.intent.request)]);return new ChildCleanupIntent(this.intent.request,{operation_id:uuidV5(this.intent.child,phase),id:this.intent.child,archived:true,expected_watermark:0n});}
 counts(){return this.db.withGuard(async guard=>Object.values((await guard.raw.get("select (select count(*) from agent_submissions), (select count(*) from data_sql_operation_receipts where kind='agent.child.submission')"))!).map(Number));}
 async close(){await this.db.owner!.close(false);await this.sql.close();}
 async reopen(){await this.close();return ChildFixture.open(this.file,this.intent);}
}
