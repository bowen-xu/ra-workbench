// Direct port: storage_migration_tests/hook_spill_receipts/cleanup_upgrade.rs.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createHash} from 'node:crypto';
import {mkdir,mkdtemp,readFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import sqlite3 from '@appthreat/sqlite3';
import type {Connection} from '../../services/core/src/storage/connection.mts';
import {migrate} from '../../services/core/src/storage/testing-migrations.mts';
import {recordMigrationChecksum,verifyRecordedMigrationChecksum} from '../../services/core/src/storage/integrity.mts';
import {LEGACY_MIGRATIONS} from '../../services/core/src/storage/migrations.mts';
import {value} from './data-migration-original-fixture.mts';
import {hookFixture,references,hashes} from './data-migration-original-hook-spill-fixture.mts';
const DEPLOYED=await readFile(new URL('../fixtures/data-migration-original/0147_deployed.sql',import.meta.url),'utf8');const CURRENT=LEGACY_MIGRATIONS.find(item=>item.version===147)!.sql;
const DEPLOYED_HASH='a0b376c0cd3b74b92b35e20563515b151e1376b909fb66f16859c066881ccd0d';const CURRENT_HASH='bd009123cb810d7d3bba6365186da07df4652aed80a3a7a29dc7c31a2aeb7077';
const root=fileURLToPath(new URL('../../.tmp/stages-3/original-hook-cleanup/',import.meta.url));await mkdir(root,{recursive:true});async function filename(){return path.join(await mkdtemp(path.join(root,'case-')),'upgrade.sqlite');}
async function deployedFixture(file:string,early:boolean){const db=await hookFixture(file);const sql=early?DEPLOYED:CURRENT;await db.exec(sql);await db.run("insert into schema_migrations(version,applied_at) values(147,'now')");await recordMigrationChecksum(db,147,sql);await db.exec("insert into content_objects(sha256,relative_path,mime_type,byte_size,created_at) values('bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb','bb/bb/evidence','text/plain',8,'now');insert into agent_hook_spill_artifacts(id,source_conversation_id,source_window_id,turn_id,phase,model_json,content_sha256) values('00000000-0000-4000-8000-000000000011','00000000-0000-4000-8000-000000000012','00000000-0000-4000-8000-000000000013','00000000-0000-4000-8000-000000000014','manual','{}','bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');insert into agent_hook_spill_previews(artifact_id,preview_sha256) values('00000000-0000-4000-8000-000000000011','cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc');");return db;}
const checksum=(db:Connection)=>value(db,'select sha256 from migration_checksums where version=147');const preview=(db:Connection)=>value(db,'select preview_sha256 from agent_hook_spill_previews');
const triggers=(db:Connection)=>db.all("select name,sql from sqlite_master where type='trigger' and name in ('agent_hook_spill_origin_delete','agent_hook_spill_grant_delete') order by name");
test('hook_spill_cleanup_freezes_both_known_147_definitions',()=>{assert.equal(createHash('sha256').update(DEPLOYED).digest('hex'),DEPLOYED_HASH);assert.equal(createHash('sha256').update(CURRENT).digest('hex'),CURRENT_HASH);});
test('hook_spill_cleanup_upgrades_both_deployed_schemas_without_rewriting_evidence_or_hashes',async()=>{
 for(const early of [true,false]){const file=await filename();let db=await deployedFixture(file,early);const before=await references(db);const oldHashes=await hashes(db);const hash=await checksum(db);const text=await preview(db);await migrate(db);assert.equal((await triggers(db)).length,2);assert.deepEqual(await references(db),before);assert.deepEqual(await hashes(db),oldHashes);assert.equal(await checksum(db),hash);assert.equal(await preview(db),text);assert.equal(await value(db,'select count(*) from pragma_foreign_key_check'),0);await db.close();db=await sqlite3.open(file);await migrate(db);assert.equal(await checksum(db),hash);assert.deepEqual(await references(db),before);assert.equal(await preview(db),text);assert.equal((await triggers(db)).length,2);await db.close();}
});
test('hook_spill_cleanup_failure_rolls_back_trigger_replacement_and_can_retry',async()=>{
 for(const early of [true,false]){const db=await deployedFixture(await filename(),early);const old=await triggers(db);const before=await references(db);const hash=await checksum(db);await db.exec("create trigger reject_148 before insert on schema_migrations when new.version=148 begin select raise(abort,'fault');end;");await assert.rejects(migrate(db));assert.deepEqual(await triggers(db),old);assert.deepEqual(await references(db),before);assert.equal(await checksum(db),hash);assert.equal(await value(db,'select count(*) from migration_checksums where version=148'),0);await db.exec('drop trigger reject_148');await migrate(db);assert.equal((await triggers(db)).length,2);assert.deepEqual(await references(db),before);assert.equal(await checksum(db),hash);await db.close();}
});
test('hook_spill_cleanup_rejects_unknown_hash_before_forward_migration',async()=>{
 const db=await deployedFixture(await filename(),true);await db.run('update migration_checksums set sha256=?1 where version=147','d'.repeat(64));const before=await references(db);await assert.rejects(migrate(db),error=>String(error).includes('迁移 147')&&String(error).includes('数据库记录：'+'d'.repeat(64))&&String(error).includes('当前构建：'+CURRENT_HASH));assert.equal((await triggers(db)).length,0);assert.deepEqual(await references(db),before);assert.equal(await checksum(db),'d'.repeat(64));assert.equal(await value(db,'select count(*) from schema_migrations where version=148'),0);await db.close();
});
test('hook_spill_cleanup_compatibility_does_not_accept_further_edits_to_147',async()=>{
 const db=await deployedFixture(await filename(),true);await verifyRecordedMigrationChecksum(db,147,CURRENT);await assert.rejects(verifyRecordedMigrationChecksum(db,147,CURRENT+'\n'));assert.equal(await checksum(db),DEPLOYED_HASH);await db.close();
});
