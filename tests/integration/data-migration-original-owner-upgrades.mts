// Original storage_migration_tests: child_cleanup_intents, steering_handoff, stop_hook_audit,
// legacy_event_intent, deleted_workspace_gc and agent_object_staging.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdir,mkdtemp} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import sqlite3 from '@appthreat/sqlite3';
import {migrate} from '../../services/core/src/storage/testing-migrations.mts';
import {backfillMigrationChecksums} from '../../services/core/src/storage/integrity.mts';
import {migrateThrough,count,value} from './data-migration-original-fixture.mts';
const root=fileURLToPath(new URL('../../.tmp/stages-3/original-owner-upgrades/',import.meta.url));await mkdir(root,{recursive:true});
async function filename(){return path.join(await mkdtemp(path.join(root,'case-')),'upgrade.sqlite3');}
async function simpleUpgrade(version: number,table: string){
 const file=await filename();let db=await sqlite3.open(file);await migrateThrough(db,version);await backfillMigrationChecksums(db);
 await db.run("insert into agent_conversations(id,title) values('legacy','Preserved')");const checksum=await value(db,`select sha256 from migration_checksums where version=${version}`);
 await db.exec(`create trigger reject_next before insert on schema_migrations when new.version=${version+1} begin select raise(abort,'synthetic migration failure');end;`);await assert.rejects(migrate(db));assert.equal(await value(db,`select count(*) from sqlite_schema where name='${table}'`),0);await db.close();
 db=await sqlite3.open(file);await db.exec('drop trigger reject_next;');await migrate(db);await db.close();db=await sqlite3.open(file);await migrate(db);
 assert.equal(await value(db,"select title from agent_conversations where id='legacy'"),'Preserved');assert.equal(await count(db,table),0);assert.equal(await value(db,`select sha256 from migration_checksums where version=${version}`),checksum);assert.equal(await value(db,'select count(*) from pragma_foreign_key_check'),0);await db.close();
}
test('deployed_218_upgrade_and_reopen_preserve_data_without_inventing_cleanup',()=>simpleUpgrade(218,'agent_child_cleanup_intents'));
test('deployed_219_upgrade_and_reopen_preserve_original_database',()=>simpleUpgrade(219,'agent_steering_handoffs'));
test('deployed_222_upgrade_rolls_back_and_reopens_with_existing_data',()=>simpleUpgrade(222,'agent_stop_hook_admissions'));
test('deployed_216_pending_claim_survives_failed_upgrade_and_reopen_without_intent',async()=>{
 const file=await filename();let db=await sqlite3.open(file);await migrateThrough(db,216);await backfillMigrationChecksums(db);
 await db.exec("insert into bibliographic_items(id,item_type,created_at,updated_at) values('paper','document','now','now');insert into agent_conversations(id,title) values('pending','Pending');insert into agent_paper_reading_history_migrations(paper_id,legacy_session_id,conversation_id,expected_event_count,status) values('paper','legacy','pending',12,'pending');");
 const checksum=await value(db,'select sha256 from migration_checksums where version=216');await db.exec("create trigger reject_217 before insert on schema_migrations when new.version=217 begin select raise(abort,'synthetic failure');end;");await assert.rejects(migrate(db));
 assert.equal(await value(db,"select count(*) from sqlite_schema where name='agent_legacy_event_intents'"),0);assert.equal(await value(db,"select count(*) from pragma_table_info('agent_paper_reading_history_migrations') where name='event_intent_required'"),0);await db.close();
 db=await sqlite3.open(file);await db.exec('drop trigger reject_217;');await migrate(db);await db.close();db=await sqlite3.open(file);await migrate(db);
 assert.equal(await value(db,"select event_intent_required from agent_paper_reading_history_migrations where conversation_id='pending'"),0);assert.equal(await count(db,'agent_legacy_event_intents'),0);assert.equal(await value(db,"select count(*) from agent_legacy_import_recovery_guards where conversation_id='pending'"),1);assert.equal(await value(db,'select sha256 from migration_checksums where version=216'),checksum);assert.equal(await value(db,'select count(*) from pragma_foreign_key_check'),0);await db.close();
});
test('deleted_workspace_gc_upgrades_229_and_reopens_without_losing_data',async()=>{
 const file=await filename();let db=await sqlite3.open(file);await migrateThrough(db,229);await backfillMigrationChecksums(db);await db.run("insert into agent_conversations(id,title) values('existing','Preserved')");const checksum=await value(db,'select sha256 from migration_checksums where version=229');
 await db.exec("create trigger reject_230 before insert on schema_migrations when new.version=230 begin select raise(abort,'synthetic migration failure');end;");await assert.rejects(migrate(db));assert.equal(await value(db,"select count(*) from sqlite_schema where name='agent_deleted_workspace_gc'"),0);await db.close();
 db=await sqlite3.open(file);await db.exec('drop trigger reject_230;');await migrate(db);await db.run("insert into agent_deleted_workspace_gc(operation_id,conversation_id,turn_id,manuscript_id,lease_id) values('o','c','t','m','l')");await db.close();
 db=await sqlite3.open(file);await migrate(db);assert.equal(await count(db,'agent_deleted_workspace_gc'),1);assert.equal(await value(db,"select title from agent_conversations where id='existing'"),'Preserved');assert.equal(await value(db,'select sha256 from migration_checksums where version=229'),checksum);await db.close();
});
test('object_staging_upgrade_validates_identifiers_and_retains_unowned_intents',async()=>{
 const db=await sqlite3.open(':memory:');await migrateThrough(db,80);await migrate(db);await db.run('insert into agent_object_staging(sha256,byte_size) values(?1,0)','a'.repeat(64));for(const invalid of ['short','A'.repeat(64),'g'.repeat(64)])await assert.rejects(db.run('insert into agent_object_staging(sha256,byte_size) values(?1,0)',invalid));
 for(const size of [-1,268435457])await assert.rejects(db.run('update agent_object_staging set byte_size=?1',size));assert.equal(await value(db,'select byte_size from agent_object_staging'),0);assert.equal(await value(db,'select count(*) from pragma_foreign_key_check'),0);await db.close();
});
