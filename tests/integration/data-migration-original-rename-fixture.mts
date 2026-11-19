// Original rename/tests.rs fixture; public catalog commands retain their original Rust model.
import {mkdir,mkdtemp} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {openFixtureConnection} from '../../services/core/tests/original/agent/sqlite-fixture-owner.mts';
import {AgentEvent} from '@research-assistant/agent-core/protocol';
import type {RenameConversation} from '@research-assistant/agent-core/conversation';
import {Database} from '../../services/core/src/data-interface/database.mts';
import {JournalCommand} from '../../services/core/src/data-interface/journal/command.mts';
import {migrate} from '../../services/core/src/storage/testing-migrations.mts';
import type {Connection} from '../../services/core/src/storage/connection.mts';
const root=fileURLToPath(new URL('../../.tmp/stages-3/original-rename/',import.meta.url));await mkdir(root,{recursive:true});
export class RenameFixture {
 private constructor(readonly directory:string,readonly sql:Connection,readonly db:Database,readonly command:RenameConversation){}
 static async open(directory:string,command:RenameConversation){const sql=await openFixtureConnection(path.join(directory,'rename.sqlite3'));sql.configure('integerMode','mixed');await migrate(sql);return new RenameFixture(directory,sql,await Database.open(sql,path.join(directory,'data-log.sqlite')),command);}
 static async create(){const command:RenameConversation={operation_id:randomUUID(),id:randomUUID(),expected_title:'A',title:'B'};const value=await RenameFixture.open(await mkdtemp(path.join(root,'case-')),command);await value.db.withGuard(guard=>guard.raw.run("insert into agent_conversations(id,title) values(?1,'A')",command.id));return value;}
 async close(){await this.db.owner?.close(false);await this.sql.close();}
 async reopen(){await this.close();return RenameFixture.open(this.directory,this.command);}
}
export function pending(command:RenameConversation,batch=randomUUID()):JournalCommand{return JournalCommand.new(command.id,batch,0n,[AgentEvent.new(command.id,1n,1n,command.operation_id,{type:'itemStarted',turnId:randomUUID(),itemId:randomUUID(),kind:{type:'assistantMessage'}})],null,1790000000000n);}
export async function metadata(db:Connection,command:RenameConversation){const row=await db.get('select title,updated_at from agent_conversations where id=?1',command.id);return [row?.title,row?.updated_at];}
export async function receiptCount(db:Connection){return Number((await db.get('select count(*) as count from data_sql_operation_receipts'))?.count);}
