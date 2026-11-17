// Source: storage_migration_tests/{provider_window_upgrade,qwen_provider_compatibility}.rs.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import type {Connection} from '../../services/core/src/storage/connection.mts';
import {migrate} from '../../services/core/src/storage/testing-migrations.mts';
import {backfillMigrationChecksums} from '../../services/core/src/storage/integrity.mts';
import {migrateThrough,value} from './data-migration-original-fixture.mts';
import {upgradeFilename,migrationHashes,jsonRows} from './data-migration-original-upgrade-fixture.mts';
async function providerWindowFixture(db: Connection){await migrateThrough(db,144);await backfillMigrationChecksums(db);await db.exec(`insert into agent_conversations(id,title) values('conversation','Existing');
insert into agent_context_checkpoints(id,conversation_id,turn_id,source_watermark,previous_window_id,schema_version,checkpoint_json,created_at)
values('one','conversation','turn',1,null,1,'{ "version":1, "sentinel":"old bytes" }','old-one'),
('two','conversation','turn',2,'one',2,'{ "version":2, "sentinel":"old bytes" }','old-two'),
('three','conversation','turn',3,'two',3,'{ "version":3, "sentinel":"old bytes" }','old-three');
insert into agent_active_context_windows(conversation_id,window_id) values('conversation','three');
insert into agent_compact_session_start(conversation_id,window_id) values('conversation','three');`);}
const windowSnapshot=(db: Connection)=>jsonRows(db,[
 'select json_array(id,conversation_id,turn_id,source_watermark,previous_window_id,schema_version,checkpoint_json,created_at) from agent_context_checkpoints order by id',
 'select json_array(conversation_id,window_id) from agent_active_context_windows order by conversation_id',
 'select json_array(conversation_id,window_id) from agent_compact_session_start order by conversation_id',
]);
const insertFour=(db: Connection)=>db.run("insert into agent_context_checkpoints(id,conversation_id,turn_id,source_watermark,previous_window_id,schema_version,checkpoint_json) values('four','conversation','turn',4,'three',4,'{}')");
test('provider_window_upgrade_preserves_legacy_bytes_pointers_pending_hooks_and_checksums_on_reopen',async()=>{
 const file=await upgradeFilename();let db=await sqlite3.open(file);await providerWindowFixture(db);const before=await windowSnapshot(db),hashes=await migrationHashes(db,144);await assert.rejects(insertFour(db));await migrate(db);
 assert.deepEqual(await windowSnapshot(db),before);assert.deepEqual(await migrationHashes(db,144),hashes);await db.close();db=await sqlite3.open(file);await migrate(db);
 assert.deepEqual(await windowSnapshot(db),before);assert.deepEqual(await migrationHashes(db,144),hashes);await insertFour(db);await assert.rejects(db.run("update agent_context_checkpoints set checkpoint_json='{}' where id='three'"));assert.equal(await value(db,'select count(*) from pragma_foreign_key_check'),0);await db.close();
});
test('provider_window_upgrade_foreign_key_failure_rolls_back_schema_data_and_migration_record',async()=>{
 const db=await sqlite3.open(':memory:');await providerWindowFixture(db);await db.exec("pragma foreign_keys=off;insert into agent_conversations(id,title) values('orphan','Fault injection');insert into agent_compact_session_start(conversation_id,window_id) values('orphan','missing');pragma foreign_keys=on;");const before=await windowSnapshot(db),hashes=await migrationHashes(db,144);
 await assert.rejects(migrate(db));assert.deepEqual(await windowSnapshot(db),before);assert.deepEqual(await migrationHashes(db,144),hashes);await assert.rejects(insertFour(db));assert.equal(await value(db,'select count(*) from schema_migrations where version=145'),0);assert.equal(await value(db,'pragma foreign_keys'),1);
 await db.run("delete from agent_compact_session_start where conversation_id='orphan'");await migrate(db);await insertFour(db);await db.close();
});
const providers=(db: Connection)=>jsonRows(db,["select json_array(provider_id,provider_kind,enabled,base_url,region,model_id,thinking_mode,timeout_ms,updated_at) from ai_provider_settings where provider_id!='qwen' order by provider_id"]);
const configuration=(db: Connection)=>jsonRows(db,['select json_array(provider_id,enabled,base_url,timeout_ms,updated_at) from llm_provider_configs order by provider_id']);
const insertReference=(db: Connection)=>db.run("insert into qwen_compatibility_probe(id,provider_id) values('qwen-reference','qwen')");
test('qwen_provider_upgrade_preserves_existing_rows_configuration_checksums_and_reopens',async()=>{
 const file=await upgradeFilename();let db=await sqlite3.open(file);await migrateThrough(db,231);await backfillMigrationChecksums(db);await db.exec("create table qwen_compatibility_probe(id text primary key,provider_id text not null references ai_provider_settings(provider_id));insert into qwen_compatibility_probe values('old-reference','deepseek');");
 const before=await providers(db),settings=await configuration(db),hashes=await migrationHashes(db,231);await assert.rejects(insertReference(db),(error: {errno?: number})=>error.errno===787);await migrate(db);await insertReference(db);await db.close();db=await sqlite3.open(file);await migrate(db);
 assert.deepEqual(await providers(db),before);assert.deepEqual(await configuration(db),settings);assert.deepEqual(await migrationHashes(db,231),hashes);assert.deepEqual(Object.values((await db.get("select provider_kind,enabled,base_url,model_id from ai_provider_settings where provider_id='qwen'"))!),['generation',0,'','']);
 assert.equal(await value(db,'select count(*) from qwen_compatibility_probe'),2);assert.equal(await value(db,'pragma integrity_check'),'ok');assert.equal(await value(db,'select count(*) from pragma_foreign_key_check'),0);await db.close();
});
test('qwen_provider_upgrade_failure_rolls_back_and_restores_foreign_keys',async()=>{
 const db=await sqlite3.open(':memory:');await migrateThrough(db,231);await backfillMigrationChecksums(db);await db.exec("create table qwen_compatibility_probe(id text primary key,provider_id text not null references ai_provider_settings(provider_id));pragma foreign_keys=off;insert into qwen_compatibility_probe values('orphan','missing');pragma foreign_keys=on;");const before=await providers(db),hashes=await migrationHashes(db,231);
 await assert.rejects(migrate(db));assert.deepEqual(await providers(db),before);assert.deepEqual(await migrationHashes(db,231),hashes);assert.equal(await value(db,'select count(*) from schema_migrations where version=232'),0);assert.equal(await value(db,"select count(*) from ai_provider_settings where provider_id='qwen'"),0);assert.equal(await value(db,'pragma foreign_keys'),1);
 await db.run("delete from qwen_compatibility_probe where id='orphan'");await migrate(db);await insertReference(db);await db.close();
});
