// Direct port: deletion/tests.rs fixture and second_prepared/counts helpers.
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {openFixtureConnection} from '../../services/core/tests/original/agent/sqlite-fixture-owner.mts';
import {AgentEvent} from '@research-assistant/agent-core/protocol';
import type {ConversationDeletionRequest} from '@research-assistant/agent-core/conversation';
import type {PreparedDeletion} from '../../services/core/src/agent/repository/index.mts';
import {SqliteConversationCatalog} from '../../services/core/src/agent/repository/index.mts';
import type {Connection} from '../../services/core/src/storage/connection.mts';
import {migrate} from '../../services/core/src/storage/testing-migrations.mts';
import {Database} from '../../services/core/src/data-interface/database.mts';
import {DataError} from '../../services/core/src/data-interface/error.mts';
import {JournalCommand} from '../../services/core/src/data-interface/journal.mts';
import {upgradeFilename} from './data-migration-original-upgrade-fixture.mts';
import {count} from './data-migration-original-fixture.mts';
export class DeletionFixture {
 private constructor(readonly file:string,readonly sql:Connection,readonly db:Database,readonly prepared:PreparedDeletion){}
 static async create(){const file=await upgradeFilename('delete.sqlite3'),sql=await openFixtureConnection(file);await migrate(sql);const db=await Database.open(sql,path.join(path.dirname(file),'data-log.sqlite')),request:ConversationDeletionRequest={request_id:randomUUID(),conversation_id:randomUUID(),binding:null,expected_title:'Synthetic delete',expected_durable_count:0n,force:false};await db.raw.run(sql=>sql.run('insert into agent_conversations(id,title,archived) values(?1,?2,1)',request.conversation_id,request.expected_title));const prepared=await new SqliteConversationCatalog(db).prepareDeletion(request);return new DeletionFixture(file,sql,db,prepared);}
 request(){return this.prepared.request();}
 catalog(){return new SqliteConversationCatalog(this.db);}
 async secondPrepared(){const request:ConversationDeletionRequest={request_id:randomUUID(),conversation_id:randomUUID(),binding:null,expected_title:'Second synthetic delete',expected_durable_count:0n,force:true};await this.db.raw.run(sql=>sql.run('insert into agent_conversations(id,title,archived) values(?1,?2,1)',request.conversation_id,request.expected_title));return this.catalog().prepareBatchDeletion(request);}
 counts(){return this.db.raw.run(async sql=>[await count(sql,'agent_conversations'),await count(sql,'agent_conversation_deletions'),await count(sql,'data_sql_operation_receipts'),await count(sql,'agent_force_delete_markers')] as const);}
 async close(){await this.db.owner!.close(false);await this.sql.close();}
 async reopen(){await this.close();const sql=await openFixtureConnection(this.file);await migrate(sql);return new DeletionFixture(this.file,sql,await Database.open(sql,path.join(path.dirname(this.file),'data-log.sqlite')),this.prepared);}
}
// Original database.rs::benchmark_snapshot is a cfg(test) inspection wrapper.
// Keep every cached field; this never drains SQL or performs a materialized read.
export async function benchmarkSnapshot(db:Database){if(!db.owner)throw new DataError('Unavailable');try{return await db.owner.inspectionGuard(async snapshot=>snapshot);}catch(cause){throw new DataError('Admission',String(cause),cause);}}
export async function acceptOtherStream(db:Database){const other=randomUUID();await db.raw.run(sql=>sql.run("insert into agent_conversations(id,title) values(?1,'Other stream')",other));const batch=randomUUID(),event=AgentEvent.new(other,1n,1n,batch,{type:'turnStarted',taskKind:'regular',turnId:randomUUID(),contextSnapshotId:randomUUID(),model:{providerId:'synthetic',modelId:'fixture',revision:null}});await db.write(JournalCommand.new(other,batch,0n,[event],null,1n),{});return other;}
