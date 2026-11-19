// Direct port: sql_immediate/fork/tests.rs fixture and complete child-absence checks.
import assert from 'node:assert/strict';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {openFixtureConnection} from '../../services/core/tests/original/agent/sqlite-fixture-owner.mts';
import {AgentEvent} from '@research-assistant/agent-core/protocol';
import {PreparedFork,SqliteConversationCatalog} from '../../services/core/src/agent/repository/index.mts';
import {Database} from '../../services/core/src/data-interface/database.mts';
import {JournalCommand} from '../../services/core/src/data-interface/journal.mts';
import {migrate} from '../../services/core/src/storage/testing-migrations.mts';
import type {Connection} from '../../services/core/src/storage/connection.mts';
import {upgradeFilename} from './data-migration-original-upgrade-fixture.mts';
export class ForkFixture {
 private constructor(readonly file:string,readonly sql:Connection,readonly db:Database,readonly prepared:PreparedFork){}
 static async create(){const file=await upgradeFilename('fork.sqlite3'),sql=await openFixtureConnection(file);await migrate(sql);const db=await Database.open(sql,path.join(path.dirname(file),'data-log.sqlite'));await db.withGuard(guard=>guard.raw.run("insert into note_pages(id,title,created_at,updated_at) values('one','Note','now','now')"));const parent=randomUUID(),child=randomUUID(),binding={kind:'note' as const,resourceId:'one'};await db.createBoundConversation({operation_id:randomUUID(),id:parent,binding});const turn=randomUUID(),batch=randomUUID(),events=[AgentEvent.new(parent,1n,1n,batch,{type:'turnStarted',taskKind:'regular',turnId:turn,contextSnapshotId:randomUUID(),model:{providerId:'synthetic',modelId:'fixture',revision:null}}),AgentEvent.new(parent,2n,1n,batch,{type:'turnFinished',turnId:turn,outcome:'completed'})];await db.write(JournalCommand.new(parent,batch,0n,events,null,1n),{});const summary=await new SqliteConversationCatalog(db).read(parent,null),prepared=PreparedFork.prepare({child_id:child,parent_id:parent,through_turn_id:turn,binding},summary,events);return new ForkFixture(file,sql,db,prepared);}
 request(){return this.prepared.request();}
 catalog(){return new SqliteConversationCatalog(this.db);}
 count(table:string,column:string,child=this.request().child_id){return this.db.raw.run(async sql=>Number(Object.values((await sql.get(`select count(*) from ${table} where ${column}=?1`,child))!)[0]));}
 async assertAbsent(){for(const [table,column] of [['agent_conversations','id'],['agent_conversation_bindings','conversation_id'],['agent_items','conversation_id'],['agent_fork_turn_sources','conversation_id'],['agent_conversation_forks','child_id'],['agent_initial_context_windows','conversation_id'],['data_sql_operation_receipts','operation_id']] as const)assert.equal(await this.count(table,column),0,table);}
 async pending(modelId:string){const parent=this.request().parent_id,batch=randomUUID(),event=AgentEvent.new(parent,3n,2n,batch,{type:'turnStarted',taskKind:'regular',turnId:randomUUID(),contextSnapshotId:randomUUID(),model:{providerId:'synthetic',modelId,revision:null}});await this.db.write(JournalCommand.new(parent,batch,2n,[event],null,2n),{});}
 async close(){await this.db.owner!.close(false);await this.sql.close();}
 async reopen(){await this.close();const sql=await openFixtureConnection(this.file);await migrate(sql);return new ForkFixture(this.file,sql,await Database.open(sql,path.join(path.dirname(this.file),'data-log.sqlite')),this.prepared);}
}
