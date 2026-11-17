// Direct port: storage_p0_migration_tests.rs at Workbench c54f796.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createHash} from 'node:crypto';
import sqlite3 from '@appthreat/sqlite3';
import type {Connection} from '../../services/core/src/storage/connection.mts';
import {migrate} from '../../services/core/src/storage/testing-migrations.mts';
import {MIGRATIONS,LEGACY_MIGRATIONS} from '../../services/core/src/storage/migrations.mts';
import {migrateThrough,value} from './data-migration-original-fixture.mts';
async function schemaObjectCount(sql:Connection,kind:string,name:string){return Number(Object.values((await sql.get('select count(*) from sqlite_master where type = ?1 and name = ?2',kind,name))!)[0]);}
async function assertDatabaseIntegrity(sql:Connection){assert.equal(await value(sql,'pragma quick_check'),'ok');assert.equal((await sql.all('pragma foreign_key_check')).length,0);}
async function insertCandidateSummary(sql:Connection){
 await sql.run(`insert into ai_runs
             (id, task_kind, status, provider_id, model_id, pipeline_version, prompt_version,
              output_schema_version, user_goal, scope_hash, input_item_count, max_input_tokens,
              max_output_tokens, timeout_ms, created_at, updated_at)
             values ('run-preserved', 'selection_explanation', 'needs_review',
                     'fixture-generation', 'fixture-v1', 'pipeline', 'prompt', 1, '', ?1,
                     0, 1000, 1000, 5000, 'now', 'now')`,'a'.repeat(64));
 await sql.run(`insert into ai_evidence_bundles
             (id, run_id, scope_hash, retrieval_config_version, validation_status, created_at)
             values ('bundle-preserved', 'run-preserved', ?1, 'fixture', 'valid', 'now')`,'a'.repeat(64));
 await sql.run(`insert into ai_candidates
             (id, run_id, evidence_bundle_id, candidate_kind, schema_version, current_revision,
              review_state, validation_status, original_payload_hash, created_at, updated_at)
             values ('candidate-preserved', 'run-preserved', 'bundle-preserved',
                     'selection_explanation_v1', 1, 1, 'unreviewed', 'valid', ?1, 'now', 'now')`,'b'.repeat(64));
 await sql.run(`insert into ai_candidate_revisions
             (id, candidate_id, revision, payload_json, payload_hash, editor_kind,
              source_run_id, parent_revision, change_reason, created_at)
             values ('revision-preserved', 'candidate-preserved', 1, '{}', ?1, 'ai',
                     'run-preserved', null, 'provider_generation', 'now')`,'b'.repeat(64));
 await sql.run(`insert into ai_candidate_summary_versions
             (id, candidate_id, candidate_revision, version, summary_text, source_kind,
              is_selected, idempotency_key, created_at)
             values ('summary-preserved', 'candidate-preserved', 1, 1,
                     'preserve this summary', 'human', 1, 'preserve', 'now')`);
}
test('repair_migration_63_keeps_its_canonical_checksum_stable',()=>{assert.equal(createHash('sha256').update(LEGACY_MIGRATIONS.find(m=>m.version===63)!.sql).digest('hex'),'003aa681fdf1c0e44d4bd93b201c5a908c378a69dc8677355d4f05c2208e4551');});
test('accepts_migration_63_checksum_recorded_before_terminal_newline_normalization',async()=>{const sql=await sqlite3.open(':memory:');await migrate(sql);await sql.run('update migration_checksums set sha256 = ?1 where version = 63','279d69137ddccd449e801429f99462cbff2da17c812c44b972016564d0219d05');await migrate(sql);await sql.close();});
test('repairs_force_delete_triggers_after_an_older_110_checksum_was_recorded',async()=>{const sql=await sqlite3.open(':memory:');await migrateThrough(sql,110);await sql.run(`insert into migration_checksums(version, sha256, recorded_at)
             values (110, ?1, 'now')`,'23ab9589f76abe3f71a633c498a24f045dc1ffd6ebb687ffd5111af12d49790e');await migrate(sql);assert.equal(Number(await value(sql,'select max(version) from schema_migrations')),MIGRATIONS.at(-1)!.version);await sql.close();});
test('repairs_registered_migration_49_when_summary_table_is_missing',async()=>{const sql=await sqlite3.open(':memory:');await migrateThrough(sql,62);await sql.exec('drop table ai_candidate_summary_versions;');await migrate(sql);assert.equal(await schemaObjectCount(sql,'table','ai_candidate_summary_versions'),1);assert.equal(await schemaObjectCount(sql,'index','ai_candidate_summary_versions_selected_idx'),1);assert.equal(Number(await value(sql,'select count(*) from schema_migrations where version in (49, 63, 64)')),3);assert.deepEqual((await sql.all('select version from migration_checksums order by version')).map(row=>Number(row.version)),MIGRATIONS.map(m=>m.version));await assertDatabaseIntegrity(sql);await sql.close();});
test('repair_migration_preserves_existing_summary_versions',async()=>{const sql=await sqlite3.open(':memory:');await migrateThrough(sql,62);await insertCandidateSummary(sql);await migrate(sql);const row=await sql.get(`select summary_text, is_selected from ai_candidate_summary_versions
             where id = 'summary-preserved'`);assert.deepEqual([row!.summary_text,Number(row!.is_selected)],['preserve this summary',1]);await assertDatabaseIntegrity(sql);await sql.close();});
test('upgrades_a_real_version_54_schema_to_the_current_version',async()=>{const sql=await sqlite3.open(':memory:');await migrateThrough(sql,54);await migrate(sql);assert.equal(Number(await value(sql,'select max(version) from schema_migrations')),MIGRATIONS.at(-1)!.version);assert.equal(await schemaObjectCount(sql,'table','paper_analysis_workflows'),1);assert.equal(await schemaObjectCount(sql,'table','ai_candidate_summary_versions'),1);await assertDatabaseIntegrity(sql);await sql.close();});
test('provider_constraint_repair_preserves_historical_openai_api_rows',async()=>{const sql=await sqlite3.open(':memory:');await migrateThrough(sql,62);await sql.exec(`pragma ignore_check_constraints = on;
             insert into ai_provider_settings
             (provider_id, provider_kind, enabled, base_url, region, model_id, thinking_mode,
              timeout_ms, updated_at)
             values ('openai_api', 'generation', 0, '', '', '', 'disabled', 120000, 'now');
             pragma ignore_check_constraints = off;`);await migrate(sql);assert.equal(Number(await value(sql,"select count(*) from ai_provider_settings where provider_id = 'openai_api'")),1);await assertDatabaseIntegrity(sql);await sql.close();});
test('refuses_a_migration_that_changed_after_its_checksum_was_recorded',async()=>{const sql=await sqlite3.open(':memory:');await migrate(sql);await sql.run('update migration_checksums set sha256 = ?2 where version = ?1',49,'0'.repeat(64));await assert.rejects(migrate(sql),error=>error.kind==='MigrationIntegrity'&&error.toString().includes('迁移 49'));await sql.close();});
test('refuses_to_start_when_a_critical_summary_index_disappears',async()=>{const sql=await sqlite3.open(':memory:');await migrate(sql);await sql.exec('drop index ai_candidate_summary_versions_candidate_idx;');await assert.rejects(migrate(sql),error=>error.kind==='MigrationIntegrity'&&error.toString().includes('关键索引'));await sql.close();});
