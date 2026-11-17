// Source: storage_migration_tests/paper_templates.rs. All original persistence assertions retained.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import {migrate} from '../../services/core/src/storage/testing-migrations.mts';
import {backfillMigrationChecksums} from '../../services/core/src/storage/integrity.mts';
import {migrateThrough,value} from './data-migration-original-fixture.mts';
import {upgradeFilename,migrationHashes} from './data-migration-original-upgrade-fixture.mts';
test('template_upgrade_preserves_confirmations_checksums_and_reopens',async()=>{
 const file=await upgradeFilename('templates.sqlite3');let db=await sqlite3.open(file);await migrateThrough(db,151);await backfillMigrationChecksums(db);
 await db.exec(`insert into bibliographic_items(id,item_type,title,created_at,updated_at) values('paper','journalArticle','Paper','now','now');
insert into ai_runs(id,task_kind,status,provider_id,model_id,pipeline_version,prompt_version,output_schema_version,user_goal,scope_hash,input_item_count,max_input_tokens,max_output_tokens,timeout_ms,created_at,updated_at)
values('run','paper_overview','needs_review','fixture-generation','v1','v1','v1',1,'preserve',lower(hex(zeroblob(32))),0,1000,1000,1000,'now','now');
insert into ai_evidence_bundles(id,run_id,scope_hash,retrieval_config_version,validation_status,created_at) values('bundle','run',lower(hex(zeroblob(32))),'v1','valid','now');
insert into ai_candidates(id,run_id,evidence_bundle_id,candidate_kind,schema_version,current_revision,review_state,validation_status,original_payload_hash,created_at,updated_at)
values('candidate','run','bundle','paper_overview_unit_v1',1,1,'unreviewed','valid',lower(hex(zeroblob(32))),'now','now');
insert into ai_candidate_revisions(id,candidate_id,revision,payload_json,payload_hash,editor_kind,source_run_id,change_reason,created_at)
values('revision','candidate',1,'{"kind":"paper_overview_unit_v1","fields":[{"field":"research_question"}]}',lower(hex(zeroblob(32))),'ai','run','generated','now');
insert into structured_reading_units(id,paper_id,unit_kind,title,body,epistemic_role,created_at,updated_at) values('unit','paper','research_question','Question','Preserved text','question','now','now');
insert into ai_overview_confirmation_batches(id,candidate_id,candidate_revision,scope_kind,paper_id,previous_candidate_review_state,idempotency_key,created_at)
values('batch','candidate',1,'field','paper','unreviewed','preserve-confirm','now');
insert into ai_overview_field_confirmations(id,batch_id,candidate_id,candidate_revision,field_kind,field_payload_hash,decision_kind,target_reading_unit_id,target_applied_revision,previous_snapshot_json,created_at)
values('confirmation','batch','candidate',1,'research_question',lower(hex(zeroblob(32))),'ai_unchanged','unit',1,'{"sentinel":"unchanged bytes"}','now');
insert into ai_overview_confirmation_undos(id,batch_id,idempotency_key,created_at) values('undo','batch','preserve-undo','now');`);
 const hashes=await migrationHashes(db,151);await migrate(db);await db.close();db=await sqlite3.open(file);await migrate(db);assert.deepEqual(await migrationHashes(db,151),hashes);
 assert.equal(await value(db,"select previous_snapshot_json from ai_overview_field_confirmations where id='confirmation'"),'{"sentinel":"unchanged bytes"}');assert.equal(await value(db,"select body from structured_reading_units where id='unit'"),'Preserved text');assert.equal(await value(db,"select batch_id from ai_overview_confirmation_undos where id='undo'"),'batch');
 await assert.rejects(db.run("update ai_overview_field_confirmations set field_kind='foreign' where id='confirmation'"));await assert.rejects(db.run("delete from ai_overview_field_confirmations where id='confirmation'"));assert.equal(await value(db,'select count(*) from pragma_foreign_key_check'),0);await db.close();
});
