// Direct port: storage_tests.rs at Workbench c54f796.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import {migrate} from '../../services/core/src/storage/testing-migrations.mts';
import {MIGRATIONS,LEGACY_MIGRATIONS} from '../../services/core/src/storage/migrations.mts';
import {count,value} from './data-migration-original-fixture.mts';
test('migrations_are_ordered_and_idempotent',async()=>{const sql=await sqlite3.open(':memory:');await migrate(sql);await migrate(sql);assert.deepEqual((await sql.all('select version from schema_migrations order by version')).map(row=>Number(row.version)),MIGRATIONS.map(m=>m.version));await sql.close();});
test('research_knowledge_migration_preserves_legacy_claims_and_evidence_links',async()=>{
 const sql=await sqlite3.open(':memory:');await sql.exec(`pragma foreign_keys = on;
             create table claims (
                 id text primary key, project_id text, statement text not null,
                 origin text not null, created_at text not null, updated_at text not null
             );
             create table evidence_links (
                 id text primary key, claim_id text not null, anchor_id text not null,
                 stance text not null, rationale text not null, created_at text not null
             );
             insert into claims values
                 ('human', null, 'Human claim', 'user', 'now', 'now'),
                 ('legacy', null, 'Legacy AI claim', 'ai', 'now', 'now');
             insert into evidence_links values
                 ('link', 'human', 'anchor', 'supports', 'direct quote', 'now');`);await sql.exec(LEGACY_MIGRATIONS.find(m=>m.version===17)!.sql);assert.deepEqual((await sql.all('select id, provenance_kind, revision from claims order by id')).map(row=>[row.id,row.provenance_kind,Number(row.revision)]),[['human','human_original',1],['legacy','legacy_ai',1]]);assert.equal(await count(sql,'evidence_links'),1);assert.equal(await count(sql,'research_object_revisions'),2);await sql.close();
});
test('unified_content_reference_view_covers_every_owning_foreign_key',async()=>{
 const sql=await sqlite3.open(':memory:');await migrate(sql);const tables=await sql.all("select name from sqlite_master where type = 'table' order by name"),owning=new Set<string>();for(const row of tables){const table=String(row.name),escaped=table.replaceAll('"','""');for(const key of await sql.all(`pragma foreign_key_list("${escaped}")`))if(key.table==='content_objects'&&key.from==='content_sha256'&&table!=='content_object_gc_candidates')owning.add(table);}assert.deepEqual([...owning].sort(),['agent_evidence_images','agent_hook_spill_artifacts','agent_note_patch_assets','attachments','docling_parse_runs','hbs_note_baseline_assets','hbs_preservation_assets','manuscript_compile_artifacts','note_block_assets','note_revision_assets','source_anchors'].sort());const view=String(await value(sql,"select sql from sqlite_master where type = 'view' and name = 'content_object_references'"));for(const table of owning)assert.ok(view.includes(`from ${table}`),`content reference view does not include ${table}`);await sql.close();
});
test('marks_unfinished_jobs_as_interrupted_on_restart',async()=>{
 const sql=await sqlite3.open(':memory:');await migrate(sql);await sql.run(`insert into import_jobs (id, source_kind, state, created_at, updated_at)
             values ('job', 'pdf', 'running', 'now', 'now')`);await sql.run(`insert into ai_runs
             (id, task_kind, status, provider_id, model_id, pipeline_version,
              prompt_version, output_schema_version, user_goal, scope_hash,
              input_item_count, max_input_tokens, max_output_tokens, timeout_ms,
              created_at, updated_at)
             values ('run', 'provider_diagnostic', 'generating', 'fixture-generation',
                     'fixture-v1', 'runtime-v1', 'diagnostic-v1', 1, '', ?1,
                     0, 100, 100, 5000, 'now', 'now')`,'a'.repeat(64));await sql.run(`insert into ai_run_stages
             (id, run_id, stage_kind, attempt, status, created_at)
             values ('stage', 'run', 'generating', 1, 'running', 'now')`);await migrate(sql);assert.equal(await value(sql,"select state from import_jobs where id = 'job'"),'interrupted');const run=await sql.get("select status, error_code from ai_runs where id = 'run'");assert.deepEqual([run!.status,run!.error_code],['failed','interrupted']);assert.equal(await value(sql,"select status from ai_run_stages where id = 'stage'"),'failed');await sql.close();
});
test('marks_shared_paper_submission_terminal_state_on_restart',async()=>{
 const sql=await sqlite3.open(':memory:');await migrate(sql);await sql.exec('pragma foreign_keys = off;');await sql.run(`insert into paper_analysis_turn_attempts
             (id, turn_id, attempt, status, normalized_messages_json,
              provider_id, model_id, created_at)
             values ('attempt', 'turn', 1, 'running', '[]', 'missing-provider', 'fixture', 'now')`);await sql.run(`insert into agent_paper_analysis_submissions
             (attempt_id, conversation_id, request_id, turn_id,
              context_snapshot_id, paper_id, created_at)
             values ('attempt', 'conversation', 'request', 'shared-turn',
                     'snapshot', 'paper', 'now')`);await sql.exec('pragma foreign_keys = on;');await migrate(sql);assert.equal(await value(sql,"select terminal_status from agent_paper_analysis_submissions where attempt_id = 'attempt'"),'interrupted');await sql.close();
});
