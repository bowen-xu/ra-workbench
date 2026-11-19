// Original sql_immediate/archive/tests.rs fixture, using its catalog validation owner.
import {mkdir,mkdtemp} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {openFixtureConnection} from '../../services/core/tests/original/agent/sqlite-fixture-owner.mts';
import type {ArchiveConversation} from '@research-assistant/agent-core/conversation';
import {Database} from '../../services/core/src/data-interface/database.mts';
import {SqliteConversationCatalog} from '../../services/core/src/agent/repository/index.mts';
import {migrate} from '../../services/core/src/storage/testing-migrations.mts';
import type {Connection} from '../../services/core/src/storage/connection.mts';
const root=fileURLToPath(new URL('../../.tmp/stages-3/original-archive/',import.meta.url));await mkdir(root,{recursive:true});
export class ArchiveFixture {
 private constructor(readonly directory:string,readonly sql:Connection,readonly db:Database,readonly command:ArchiveConversation){}
 static async open(directory:string,command:ArchiveConversation){const sql=await openFixtureConnection(path.join(directory,'archive.sqlite3'));sql.configure('integerMode','mixed');await migrate(sql);return new ArchiveFixture(directory,sql,await Database.open(sql,path.join(directory,'data-log.sqlite')),command);}
 static async create(){const command:ArchiveConversation={operation_id:randomUUID(),id:randomUUID(),archived:true,expected_watermark:0n};const value=await ArchiveFixture.open(await mkdtemp(path.join(root,'case-')),command);await value.db.withGuard(guard=>guard.raw.run("insert into agent_conversations(id,title) values(?1,'Archive fixture')",command.id));return value;}
 catalog(){return new SqliteConversationCatalog(this.db);}
 prepared(){return this.catalog().validateArchive(this.command);}
 async close(){await this.db.owner?.close(false);await this.sql.close();}
 async reopen(){await this.close();return ArchiveFixture.open(this.directory,this.command);}
}
export async function archiveMetadata(db:Connection,command:ArchiveConversation){const row=await db.get('select archived,updated_at from agent_conversations where id=?1',command.id);return [Number(row?.archived)===1,row?.updated_at] as const;}
export async function archiveReceiptCount(db:Connection){return Number((await db.get('select count(*) as count from data_sql_operation_receipts'))?.count);}
