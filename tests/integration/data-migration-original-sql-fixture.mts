// Original sql_immediate/tests.rs fixture and pending JournalCommand.
import {mkdir,mkdtemp} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {openFixtureConnection} from '../../services/core/tests/original/agent/sqlite-fixture-owner.mts';
import {AgentEvent} from '@research-assistant/agent-core/protocol';
import {Database} from '../../services/core/src/data-interface/database.mts';
import {AuthorizeRollback} from '../../services/core/src/data-interface/sql-immediate/types.mts';
import {JournalCommand} from '../../services/core/src/data-interface/journal/command.mts';
import {migrate} from '../../services/core/src/storage/testing-migrations.mts';
import type {Connection} from '../../services/core/src/storage/connection.mts';
const root=fileURLToPath(new URL('../../.tmp/stages-3/original-sql-immediate/',import.meta.url));await mkdir(root,{recursive:true});
export class SqlFixture {
 private constructor(readonly directory:string,readonly sql:Connection,readonly db:Database,readonly command:AuthorizeRollback){}
 static async open(directory:string,command:AuthorizeRollback):Promise<SqlFixture>{const sql=await openFixtureConnection(path.join(directory,'fixture.sqlite3'));sql.configure('integerMode','mixed');await migrate(sql);return new SqlFixture(directory,sql,await Database.open(sql,path.join(directory,'data-log.sqlite')),command);}
 static async create():Promise<SqlFixture>{const command=new AuthorizeRollback(randomUUID(),randomUUID(),{kind:'note',resourceId:'sql-note'});const value=await SqlFixture.open(await mkdtemp(path.join(root,'case-')),command);
 await value.db.withGuard(async guard=>{await guard.raw.run("insert into note_pages(id,title,created_at,updated_at) values('sql-note','Note','now','now'),('other-note','Other','now','now')");await guard.raw.run("insert into agent_conversations(id,title) values(?1,'SQL')",command.conversationId);await guard.raw.run("insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values(?1,'note','sql-note'),(?1,'note','other-note')",command.conversationId);});return value;}
 async close(){await this.db.owner?.close(false);await this.sql.close();}
 async reopen(){await this.close();return SqlFixture.open(this.directory,this.command);}
}
export function pending(command:AuthorizeRollback,batchId:string=randomUUID()):JournalCommand{return JournalCommand.new(command.conversationId,batchId,0n,[AgentEvent.new(command.conversationId,1n,1n,command.operationId,{type:'itemStarted',turnId:randomUUID(),itemId:randomUUID(),kind:{type:'assistantMessage'}})],null,1790000000000n);}
export async function count(db:Connection,table:'grant'|'receipt'):Promise<number>{return Number((await db.get(table==='grant'?'select count(*) as count from agent_rollback_authority':'select count(*) as count from data_sql_operation_receipts'))?.count);}
