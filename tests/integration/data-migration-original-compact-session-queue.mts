// Direct port: storage_migration_tests/compact_session_queue.rs.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdir,mkdtemp} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import sqlite3 from '@appthreat/sqlite3';
import {migrate} from '../../services/core/src/storage/testing-migrations.mts';
import {backfillMigrationChecksums} from '../../services/core/src/storage/integrity.mts';
import {migrateThrough,value} from './data-migration-original-fixture.mts';
const root=fileURLToPath(new URL('../../.tmp/stages-3/original-compact-queue/',import.meta.url));await mkdir(root,{recursive:true});
async function filename(){return path.join(await mkdtemp(path.join(root,'case-')),'queue-upgrade.sqlite3');}
const SEED="insert into agent_conversations(id,title) values('conversation','Existing');insert into agent_context_checkpoints(id,conversation_id,turn_id,source_watermark,previous_window_id,schema_version,checkpoint_json) values('one','conversation','turn',1,null,1,'{}'),('two','conversation','turn',1,'one',1,'{}');";
test('deployed_220_pending_hook_upgrades_and_reopens_as_queue',async()=>{
 const file=await filename();let db=await sqlite3.open(file);await migrateThrough(db,220);await backfillMigrationChecksums(db);await db.exec(SEED+"insert into agent_active_context_windows(conversation_id,window_id) values('conversation','one');insert into agent_compact_session_start(conversation_id,window_id) values('conversation','one');");const checksum=await value(db,'select sha256 from migration_checksums where version=220');await db.close();
 db=await sqlite3.open(file);await db.exec("create trigger reject_221 before insert on schema_migrations when new.version=221 begin select raise(abort,'synthetic failure');end;");await assert.rejects(migrate(db));assert.equal(await value(db,"select window_id from agent_compact_session_start where conversation_id='conversation'"),'one');assert.equal(await value(db,"select count(*) from pragma_table_info('agent_compact_session_start') where name='ordinal'"),0);await db.exec('drop trigger reject_221;');await migrate(db);await db.run("insert into agent_compact_session_start(conversation_id,window_id) values('conversation','two')");await db.close();
 db=await sqlite3.open(file);await migrate(db);assert.deepEqual((await db.all("select window_id from agent_compact_session_start where conversation_id='conversation' order by ordinal")).map(row=>row.window_id),['one','two']);assert.equal(await value(db,'select sha256 from migration_checksums where version=220'),checksum);assert.equal(await value(db,'select count(*) from pragma_foreign_key_check'),0);await db.close();
});
test('deployed_221_queue_and_trigger_upgrade_reopen_without_losing_data',async()=>{
 const file=await filename();let db=await sqlite3.open(file);await migrateThrough(db,221);await backfillMigrationChecksums(db);await db.exec(SEED+"insert into agent_compact_session_start(conversation_id,window_id) values('conversation','one'),('conversation','two');");const checksum=await value(db,'select sha256 from migration_checksums where version=221');await db.close();db=await sqlite3.open(file);await migrate(db);await db.close();db=await sqlite3.open(file);await migrate(db);
 assert.deepEqual((await db.all('select window_id from agent_compact_session_start order by ordinal')).map(row=>row.window_id),['one','two']);assert.equal(await value(db,'select sha256 from migration_checksums where version=221'),checksum);assert.equal(await value(db,'select count(*) from pragma_foreign_key_check'),0);await db.close();
});
