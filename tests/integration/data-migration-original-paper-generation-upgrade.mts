// Source: storage_migration_tests/paper_generation.rs.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import {migrate} from '../../services/core/src/storage/testing-migrations.mts';
import {backfillMigrationChecksums} from '../../services/core/src/storage/integrity.mts';
import {migrateThrough,value} from './data-migration-original-fixture.mts';
import {upgradeFilename,migrationHashes} from './data-migration-original-upgrade-fixture.mts';
test('paper_generation_upgrade_preserves_bindings_and_checksums_on_reopen',async()=>{
 const file=await upgradeFilename();let db=await sqlite3.open(file);await migrateThrough(db,184);await backfillMigrationChecksums(db);const before=await migrationHashes(db,184);
 await db.exec(`insert into bibliographic_items(id,item_type,title,created_at,updated_at) values('paper','document','Paper','now','now');
insert into agent_conversations(id,title,archived) values('old','Portrait',0),('current','Reading',1);
insert into ai_runs(id,task_kind,status,provider_id,model_id,pipeline_version,prompt_version,output_schema_version,scope_hash,max_input_tokens,max_output_tokens,timeout_ms,created_at,updated_at)
values('portrait','paper_profile_classification','needs_review','fixture-generation','fixture-v1','v1','v1',1,lower(hex(zeroblob(32))),1000,1000,1000,'before','before');
insert into ai_scope_items(id,run_id,ordinal,item_kind,object_id,parent_object_id,snapshot_hash,created_at)
values('scope','portrait',0,'attachment','pdf','paper',lower(hex(zeroblob(32))),'before');
insert into agent_legacy_ai_run_bindings(ai_run_id,conversation_id,request_id,task_kind,created_at)
values('portrait','old','request','paper_profile_classification','before');
insert into paper_context_snapshots(id,paper_id,context_hash,context_schema_version,created_at)
values('source','paper',lower(hex(zeroblob(32))),1,'now');
insert into paper_analysis_workflows(id,paper_id,context_snapshot_id,status,provider_id,model_id,prompt_set_version,created_at,updated_at)
values('reading','paper','source','overview_ready','fixture-generation','fixture-v1','v1','now','now');
insert into agent_paper_analysis_bindings(workflow_id,conversation_id,paper_id,context_snapshot_id,created_at)
values('reading','current','paper','source','now');`);
 await migrate(db);assert.equal(await value(db,"select conversation_id from paper_generation_conversations where paper_id='paper'"),'current');
 await db.exec(`insert into paper_analysis_workflows(id,paper_id,context_snapshot_id,status,provider_id,model_id,prompt_set_version,created_at,updated_at)
values('reading-again','paper','source','overview_ready','fixture-generation','fixture-v1','v1','now','now');
insert into agent_paper_analysis_bindings(workflow_id,conversation_id,paper_id,context_snapshot_id,created_at)
values('reading-again','current','paper','source','now');`);await db.close();db=await sqlite3.open(file);await migrate(db);
 assert.deepEqual(await migrationHashes(db,184),before);assert.equal(await value(db,"select count(*) from agent_paper_analysis_bindings where conversation_id='current'"),2);assert.equal(await value(db,"select archived from agent_conversations where id='current'"),1);
 // Original migration retains the archived pointer; admission owns replacement.
 assert.equal(await value(db,"select conversation_id from paper_generation_conversations where paper_id='paper'"),'current');assert.equal(await value(db,'select count(*) from pragma_foreign_key_check'),0);await db.close();
});
