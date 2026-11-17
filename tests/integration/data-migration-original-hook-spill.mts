// Direct port: storage_migration_tests/hook_spill_receipts.rs.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdir,mkdtemp} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import sqlite3 from '@appthreat/sqlite3';
import {migrate} from '../../services/core/src/storage/testing-migrations.mts';
import {value} from './data-migration-original-fixture.mts';
import {hookFixture,references,hashes} from './data-migration-original-hook-spill-fixture.mts';
const root=fileURLToPath(new URL('../../.tmp/stages-3/original-hook-spill/',import.meta.url));await mkdir(root,{recursive:true});
async function filename(){return path.join(await mkdtemp(path.join(root,'case-')),'upgrade.sqlite');}
test('hook_spill_receipts_upgrade_retains_references_and_old_checksums_on_reopen',async()=>{
 const file=await filename();let db=await hookFixture(file);const before=await references(db);const checksums=await hashes(db);assert.equal(before.length,1);await migrate(db);assert.deepEqual(await references(db),before);assert.deepEqual(await hashes(db),checksums);assert.equal(await value(db,'select count(*) from pragma_foreign_key_check'),0);await db.close();db=await sqlite3.open(file);await migrate(db);assert.deepEqual(await references(db),before);assert.deepEqual(await hashes(db),checksums);await db.close();
});
test('hook_spill_receipts_migration_failure_restores_previous_view_and_schema',async()=>{
 const db=await hookFixture(await filename());const before=await references(db);const checksums=await hashes(db);await db.exec("create trigger reject_147 before insert on schema_migrations when new.version=147 begin select raise(abort,'migration fault');end;");await assert.rejects(migrate(db));assert.deepEqual(await references(db),before);assert.deepEqual(await hashes(db),checksums);assert.equal(await value(db,"select count(*) from sqlite_master where name in ('agent_hook_spill_artifacts','agent_hook_spill_previews','agent_hook_spill_grants')"),0);await db.exec('drop trigger reject_147');await migrate(db);assert.deepEqual(await references(db),before);await db.close();
});
