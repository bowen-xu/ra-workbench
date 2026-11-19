// Direct port: create_bound/tests.rs fixture; public catalog commands retain the original model.
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {openFixtureConnection} from '../../services/core/tests/original/agent/sqlite-fixture-owner.mts';
import {AgentEvent} from '@research-assistant/agent-core/protocol';
import type {CreateBoundConversation} from '@research-assistant/agent-core/conversation';
import type {Connection} from '../../services/core/src/storage/connection.mts';
import {Database} from '../../services/core/src/data-interface/database.mts';
import {JournalCommand} from '../../services/core/src/data-interface/journal.mts';
import {migrate} from '../../services/core/src/storage/testing-migrations.mts';
import {upgradeFilename} from './data-migration-original-upgrade-fixture.mts';
import {count} from './data-migration-original-fixture.mts';
export class CreationFixture {
 private constructor(readonly file:string,readonly sql:Connection,readonly db:Database,readonly command:CreateBoundConversation){}
 static async open(file:string,command:CreateBoundConversation){const sql=await openFixtureConnection(file);await migrate(sql);return new CreationFixture(file,sql,await Database.open(sql,path.join(path.dirname(file),'data-log.sqlite')),command);}
 static async create(){const fixture=await CreationFixture.open(await upgradeFilename('create-bound.sqlite3'),{operation_id:randomUUID(),id:randomUUID(),binding:{kind:'note',resourceId:'one'}});await fixture.db.withGuard(guard=>guard.raw.run("insert into note_pages(id,title,created_at,updated_at) values('one','One','now','now'),('two','Two','now','now')"));return fixture;}
 async otherConversation(){const id=randomUUID();await this.db.withGuard(guard=>guard.raw.run("insert into agent_conversations(id,title) values(?1,'Pending')",id));return id;}
 async observer(){return openFixtureConnection(this.file);}
 async close(){await this.db.owner!.close(false);await this.sql.close();}
 async reopen(){await this.close();return CreationFixture.open(this.file,this.command);}
}
export async function records(db:Connection){return [await count(db,'agent_conversations'),await count(db,'agent_conversation_bindings'),await count(db,'data_sql_operation_receipts')] as const;}
export async function metadata(db:Connection,id:string){const row=await db.get("select c.title,c.archived,c.durable_count,c.created_at,c.updated_at,b.created_at as binding_created_at from agent_conversations c join agent_conversation_bindings b on b.conversation_id=c.id where c.id=?1 and b.resource_kind='note' and b.resource_id='one'",id);return [row!.title,Number(row!.archived)===1,BigInt(String(row!.durable_count)),row!.created_at,row!.updated_at,row!.binding_created_at] as const;}
export function pending(id:string,batch:string){return JournalCommand.new(id,batch,0n,[AgentEvent.new(id,1n,1n,batch,{type:'itemStarted',turnId:randomUUID(),itemId:randomUUID(),kind:{type:'assistantMessage'}})],null,1790000000000n);}
