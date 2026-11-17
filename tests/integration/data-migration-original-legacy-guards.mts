// Direct port: storage_migration_tests/legacy_import_recovery_guard.rs.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdir,mkdtemp} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import sqlite3 from '@appthreat/sqlite3';
import type {Connection} from '../../services/core/src/storage/connection.mts';
import {migrate} from '../../services/core/src/storage/testing-migrations.mts';
import {backfillMigrationChecksums} from '../../services/core/src/storage/integrity.mts';
import {migrateThrough,value} from './data-migration-original-fixture.mts';
const root=fileURLToPath(new URL('../../.tmp/stages-3/original-legacy-guards/',import.meta.url));await mkdir(root,{recursive:true});
async function filename(){return path.join(await mkdtemp(path.join(root,'case-')),'legacy-guard.sqlite3');}
async function seed(db:Connection){await db.exec("insert into bibliographic_items(id,item_type,created_at,updated_at) values('paper','document','now','now');insert into agent_conversations(id,title) values('pending','Pending'),('complete','Complete');insert into agent_paper_reading_history_migrations(paper_id,legacy_session_id,conversation_id,expected_event_count,status) values('paper','p','pending',12,'pending'),('paper','c','complete',8,'complete');");}
async function guards(db:Connection){return (await db.all('select conversation_id from agent_legacy_import_recovery_guards order by conversation_id')).map(row=>row.conversation_id);}
async function oldChecksums(db:Connection){return db.all('select version,sha256 from migration_checksums where version<=215 order by version');}
test('deployed_215_backfills_pending_guards_and_retains_them_across_paper_deletion_and_reopen',async()=>{
 const file=await filename();let db=await sqlite3.open(file);await migrateThrough(db,215);await backfillMigrationChecksums(db);await seed(db);const checksums=await oldChecksums(db);await migrate(db);assert.deepEqual(await guards(db),['pending']);assert.deepEqual(await oldChecksums(db),checksums);await db.run("delete from bibliographic_items where id='paper'");assert.deepEqual(await guards(db),['pending']);assert.equal(await value(db,'select count(*) from agent_paper_reading_history_migrations'),0);await db.close();db=await sqlite3.open(file);await migrate(db);assert.deepEqual(await guards(db),['pending']);assert.deepEqual(await oldChecksums(db),checksums);await db.run("delete from agent_conversations where id='pending'");assert.deepEqual(await guards(db),[]);assert.equal(await value(db,'select count(*) from pragma_foreign_key_check'),0);await db.close();
});
test('new_pending_and_completed_claims_update_guard_in_their_transaction',async()=>{
 const db=await sqlite3.open(':memory:');await migrateThrough(db,216);await seed(db);assert.deepEqual(await guards(db),['pending']);await db.run("update agent_paper_reading_history_migrations set status='complete' where conversation_id='pending'");assert.deepEqual(await guards(db),[]);await db.run("update agent_paper_reading_history_migrations set status='pending' where conversation_id='complete'");assert.deepEqual(await guards(db),['complete']);await db.run("delete from agent_paper_reading_history_migrations where conversation_id='complete'");assert.deepEqual(await guards(db),['complete']);await db.close();
});
test('failed_216_registration_rolls_back_ddl_and_backfill_then_reopens',async()=>{
 const file=await filename();let db=await sqlite3.open(file);await migrateThrough(db,215);await backfillMigrationChecksums(db);await seed(db);const checksums=await oldChecksums(db);await db.exec("create trigger reject_216 before insert on schema_migrations when new.version=216 begin select raise(abort,'synthetic failure');end;");await assert.rejects(migrate(db));assert.equal(await value(db,"select count(*) from sqlite_schema where name='agent_legacy_import_recovery_guards'"),0);assert.deepEqual(await oldChecksums(db),checksums);await db.close();db=await sqlite3.open(file);await db.exec('drop trigger reject_216;');await migrate(db);assert.deepEqual(await guards(db),['pending']);assert.deepEqual(await oldChecksums(db),checksums);await db.close();
});
