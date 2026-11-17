// Original storage_migration_tests/context_fragments_upgrade.rs, both deployed definitions.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import sqlite3 from '@appthreat/sqlite3';
import type {Connection} from '../../services/core/src/storage/connection.mts';
import {StorageError} from '../../services/core/src/storage/error.mts';
import {LEGACY_MIGRATIONS} from '../../services/core/src/storage/migrations.mts';
import {migrate} from '../../services/core/src/storage/testing-migrations.mts';
import {backfillMigrationChecksums,verifyRecordedMigrationChecksum} from '../../services/core/src/storage/integrity.mts';
import {migrateThrough,value} from './data-migration-original-fixture.mts';
import {upgradeFilename} from './data-migration-original-upgrade-fixture.mts';
const ORIGINAL=LEGACY_MIGRATIONS.find(m=>m.version===136)!.sql;
const HARDENED=await readFile(new URL('../fixtures/data-migration-original/0136_hardened.sql',import.meta.url),'utf8');
const ORIGINAL_HASH='bd3be6e33b9eac03736470114ebf563a55dc8cc698bb64c0c7be038ff4717467',HARDENED_HASH='f720122dafd68e14302352941e8987bea4922bf0c4798fbf99a913e12b7be463';
async function fixture(db:Connection,hardened:boolean,maximum:number){await migrateThrough(db,135);for(const migration of LEGACY_MIGRATIONS){if(migration.version<=135||migration.version>maximum)continue;await db.exec(migration.version===136&&hardened?HARDENED:migration.sql);await db.run("insert into schema_migrations(version,applied_at) values(?1,'now')",migration.version);}await backfillMigrationChecksums(db);if(hardened)await db.run('update migration_checksums set sha256=?1 where version=136',HARDENED_HASH);await db.exec(`insert into agent_conversations(id,title) values('conversation','Existing');
insert into agent_items(conversation_id,ordinal,schema_version,payload_json) values('conversation',0,1,'{}');
insert into agent_context_fragments(conversation_id,window_id,boundary_seq,turn_id,anchor_item_id,fragments_json)
values('conversation','window',1,'turn','anchor','["original context"]');`);}
const checksum=(db:Connection)=>value(db,'select sha256 from migration_checksums where version=136');
const integrity=(error:unknown)=>error instanceof StorageError&&error.kind==='MigrationIntegrity';
test('deployed_136_bytes_are_pinned',()=>{assert.equal(createHash('sha256').update(ORIGINAL).digest('hex'),ORIGINAL_HASH);assert.equal(createHash('sha256').update(HARDENED).digest('hex'),HARDENED_HASH);});
test('both_deployed_schemas_preserve_context_and_checksums_across_upgrade_and_reopen',async()=>{
 for(const hardened of [false,true])for(const maximum of [136,141]){const file=await upgradeFilename();let db=await sqlite3.open(file);await fixture(db,hardened,maximum);const recorded=await checksum(db);await migrate(db);await db.close();db=await sqlite3.open(file);await migrate(db);assert.equal(await checksum(db),recorded);assert.deepEqual(Object.values((await db.get('select fragments_json,boundary_ordinal from agent_context_fragments'))!),['["original context"]',0]);await assert.rejects(db.run("update agent_context_fragments set turn_id='changed'"));await assert.rejects(db.run("insert into agent_context_fragments(conversation_id,window_id,boundary_seq,turn_id,anchor_item_id,fragments_json) values('conversation','window',2,'turn','anchor','[]')"));await db.run("delete from agent_items where conversation_id='conversation'");assert.equal(await value(db,'select count(*) from agent_context_fragments'),0);await db.close();}
});
test('orphaned_boundary_rolls_back_upgrade_without_discarding_context',async()=>{
 const db=await sqlite3.open(':memory:');await fixture(db,false,141);await db.run('delete from agent_items');await assert.rejects(migrate(db),integrity);assert.equal(await value(db,'select fragments_json from agent_context_fragments'),'["original context"]');assert.equal(await value(db,'select count(*) from schema_migrations where version=142'),0);assert.equal(await checksum(db),ORIGINAL_HASH);assert.equal(await value(db,'pragma foreign_keys'),1);await db.close();
});
test('unknown_checksum_is_rejected_before_forward_upgrade',async()=>{const db=await sqlite3.open(':memory:');await fixture(db,false,141);await db.run('update migration_checksums set sha256=?1 where version=136','0'.repeat(64));await assert.rejects(migrate(db),integrity);assert.equal(await value(db,'select count(*) from schema_migrations where version=142'),0);await db.close();});
test('known_hardened_hash_does_not_authorize_other_source_edits',async()=>{const db=await sqlite3.open(':memory:');await fixture(db,true,141);await verifyRecordedMigrationChecksum(db,136,ORIGINAL);await assert.rejects(verifyRecordedMigrationChecksum(db,136,ORIGINAL+'\n'));assert.equal(await checksum(db),HARDENED_HASH);await db.close();});
