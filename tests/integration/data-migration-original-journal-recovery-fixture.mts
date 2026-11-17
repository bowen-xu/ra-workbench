// Original coalescer_recovery_tests.rs::open, prefix and messages.
import path from 'node:path';
import sqlite3 from '@appthreat/sqlite3';
import type {Connection} from '../../services/core/src/storage/connection.mts';
import {Database} from '../../services/core/src/data-interface/database.mts';
import {migrate} from '../../services/core/src/storage/testing-migrations.mts';
import {upgradeFilename} from './data-migration-original-upgrade-fixture.mts';
import {value} from './data-migration-original-fixture.mts';
export class RecoveryFixture {
 private constructor(readonly file:string,readonly sql:Connection,readonly db:Database){}
 static async open(file:string){const sql=await sqlite3.open(file);await migrate(sql);const db=await Database.open(sql,path.join(path.dirname(file),'data-log.sqlite'));return new RecoveryFixture(file,sql,db);}
 static async create(){return RecoveryFixture.open(await upgradeFilename('fixture.sqlite3'));}
 async close(){await this.db.owner!.close(false);await this.sql.close();}
}
export async function prefix(db:Connection){return [Number(await value(db,'select materialized_position from data_runtime_state')),Number(await value(db,'select count(*) from data_operation_receipts')),Number(await value(db,'select count(*) from agent_journal_records')),db.inTransaction] as const;}
export async function messages(db:Connection){return (await db.all('select conversation_id,body,last_ordinal,completed from agent_messages order by conversation_id')).map(row=>[row.conversation_id,row.body,BigInt(String(row.last_ordinal)),Number(row.completed)===1]);}
export async function totalChanges(db:Connection){return BigInt(String(await value(db,'select total_changes()')));}
