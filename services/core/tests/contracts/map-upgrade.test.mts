import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, rm} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import sqlite3 from '@appthreat/sqlite3';
import {AppStore} from '../../src/storage/app-store.mts';
import {AppStorePorts} from '../../src/storage/ports.mts';
import {MIGRATIONS} from '../../src/storage/migrations.mts';
import {sources} from '../../src/app/core-sources.mts';
import {RuntimeEvents} from '../../src/runtime-events.mts';
import {openNoteProjectionRuntime} from '../../src/notes/catalog/node-runtime.mts';

/** A deployed v234 pair: the same physical database and log without the newer migrations. */
test('a deployed v234 database upgrades in place, keeps its data and reopens', async t => {
  const parent = resolve('.tmp/map-fixture-upgrade'); await mkdir(parent, {recursive: true});
  const root = await mkdtemp(join(parent, 'db-')); t.after(() => rm(root, {recursive: true, force: true}));
  using runtime = await openNoteProjectionRuntime();
  const paths = {dataDirectory: join(root, 'data'), agentConfigurationDirectory: join(root, 'configuration')};
  const open = () => AppStore.openWithPaths(paths, AppStorePorts.withEvents(new RuntimeEvents(() => {}), {...sources(), noteProjectionRuntime: runtime}));
  const created = await open();
  await created.query(sql => sql.exec("create table upgrade_sentinel(value text not null); insert into upgrade_sentinel values('原始资料');"));
  // Conversations bound and forked under the deployed definition, before migration 245 rebuilds the two tables.
  await created.query(sql => sql.exec("insert into agent_conversations(id,title) values ('upgrade-parent','Parent'),('upgrade-child','Child'); insert into agent_conversation_bindings values ('upgrade-parent','note','original','original-time'); insert into agent_conversation_forks values ('upgrade-child','upgrade-parent','turn',5,'note','original','fork-time'); insert into research_projects(id,title,summary,created_at) values ('upgrade-proj','Project','s','2026'); insert into project_items(project_id,item_id,added_at) values ('upgrade-proj','legacy-member','2026');"));
  await created.sharedAgentConnection().close();
  const database = await sqlite3.open(join(paths.dataDirectory, 'research-assistant.sqlite3'));
  const deployed = MIGRATIONS.find(value => value.version === 235); assert.ok(deployed);
  const legacyTable = (suffix = '') => suffix === '' ? ['knowledge', 'maps'].join('_') : ['knowledge', 'map', suffix].join('_');
  try {
    for (const table of [legacyTable('commit_receipts'), legacyTable('themes'), legacyTable('references'), legacyTable('associations'), legacyTable('nodes'), legacyTable(), legacyTable('state')])
      await database.exec(`drop table ${table}`);
    await database.exec('drop view if exists core_tags_v1; drop view if exists core_content_objects_v1; drop view if exists core_projects_v1; drop view if exists core_project_members_v1; drop view if exists core_note_pages_v1; drop view if exists core_note_blocks_v1; drop view if exists core_note_links_v1; drop view if exists core_note_page_tags_v1; drop view if exists core_project_note_pages_v1; drop view if exists core_project_reading_notes_v1; drop view if exists core_note_revisions_v1; drop view if exists core_note_block_assets_v1; drop view if exists core_note_revision_assets_v1; drop view if exists core_reading_note_tags_v1; drop view if exists core_ai_runs_v1; drop view if exists core_ai_scope_items_v1; drop view if exists core_ai_run_stages_v1; drop view if exists core_ai_evidence_bundles_v1; drop view if exists core_ai_candidates_v1; drop view if exists core_ai_candidate_revisions_v1; drop view if exists core_ai_candidate_summary_versions_v1;');
    await database.exec('drop table plugin_data_adoptions; drop table plugin_operation_receipts; drop table plugin_data_migrations; drop table plugin_data_crossings;');
    await database.exec('delete from schema_migrations where version >= 235; delete from migration_checksums where version >= 235;');
  } finally {await database.close();}
  for (let generation = 0; generation < 2; generation++) {
    const store = await open();
    try {
      await store.query(async sql => {
        assert.equal((await sql.get('select value from upgrade_sentinel'))?.value, '原始资料');
        assert.equal((await sql.get('select sha256 from migration_checksums where version = 235'))?.sha256, deployed.sha256);
        assert.deepEqual(await sql.all('pragma foreign_key_check'), []);
        // The plugin's tables stay data-only until an owner declares them; Core
        // never names the plugin that will adopt them.
        for (const table of [legacyTable(), legacyTable('nodes'), legacyTable('associations'), legacyTable('references'), legacyTable('themes')])
          assert.equal((await sql.get(`select count(*) as count from ${table}`))?.count, 0, table);
        // The frozen migration owns one state row; it carries no plugin data.
        assert.deepEqual(await sql.get(`select legacy_imported, themes_revision from ${legacyTable('state')}`), {legacy_imported: 0, themes_revision: 0});
        assert.equal((await sql.get('select count(*) as count from plugin_data_adoptions'))?.count, 0);
        assert.equal(Number((await sql.get('select version from schema_migrations order by version desc limit 1'))?.version), 249);
        // Migration 245 kept every binding and lineage row, and the kind is no longer limited to Core's own names.
        const binding = await sql.get("select * from agent_conversation_bindings where conversation_id='upgrade-parent'");
        assert.deepEqual(Object.values(binding ?? {}).map(value => typeof value === 'bigint' ? Number(value) : value), ['upgrade-parent', 'note', 'original', 'original-time']);
        const fork = await sql.get("select * from agent_conversation_forks where child_id='upgrade-child'");
        assert.deepEqual(Object.values(fork ?? {}).map(value => typeof value === 'bigint' ? Number(value) : value), ['upgrade-child', 'upgrade-parent', 'turn', 5, 'note', 'original', 'fork-time']);
        await sql.exec("insert or ignore into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values ('upgrade-child','specimen:v2','retained')");
        await assert.rejects(sql.exec("insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values ('upgrade-child','not a kind','retained')"));
        assert.equal((await sql.get("select count(*) as count from sqlite_master where name in ('agent_conversation_bindings_resource_idx','agent_conversation_forks_parent')"))?.count, 2);
        // Migration 246 opens ai_runs task_kind/status and ai_run_stages stage_kind while keeping indexes and views valid.
        const providerRow = await sql.get("select provider_id from ai_provider_settings order by provider_id limit 1") as {provider_id?: unknown} | undefined;
        assert.ok(typeof providerRow?.provider_id === 'string');
        await sql.run(
          "insert or ignore into ai_runs(id,task_kind,status,provider_id,model_id,pipeline_version,prompt_version,output_schema_version,user_goal,scope_hash,input_item_count,max_input_tokens,max_output_tokens,timeout_ms,created_at,updated_at) values('upgrade-run','specimen:analyze','queued',?1,'fixture-model','v1','v1',1,?2,?3,0,100,100,1000,'upgrade-time','upgrade-time')",
          [providerRow.provider_id, 'g'.repeat(3000), '0'.repeat(64)],
        );
        await sql.run(
          "insert or ignore into ai_run_stages(id,run_id,stage_kind,attempt,status,created_at) values('upgrade-stage','upgrade-run','custom_stage:v1',1,'running','upgrade-time')",
        );
        await assert.rejects(sql.run(
          "insert into ai_runs(id,task_kind,status,provider_id,model_id,pipeline_version,prompt_version,output_schema_version,user_goal,scope_hash,input_item_count,max_input_tokens,max_output_tokens,timeout_ms,created_at,updated_at) values('bad-kind-run','not a kind','queued',?1,'fixture-model','v1','v1',1,'',?2,0,100,100,1000,'upgrade-time','upgrade-time')",
          [providerRow.provider_id, '0'.repeat(64)],
        ));
        await assert.rejects(sql.exec(
          "insert into ai_run_stages(id,run_id,stage_kind,attempt,status,created_at) values('bad-stage','upgrade-run','not a kind',1,'running','upgrade-time')",
        ));
        assert.equal((await sql.get("select count(*) as count from sqlite_master where type='index' and name in ('ai_runs_status_created_idx','ai_runs_provider_created_idx','ai_run_stages_run_idx','ai_scope_items_run_idx')"))?.count, 4);
        assert.equal((await sql.get("select task_kind from core_ai_runs_v1 where id='upgrade-run'"))?.task_kind, 'specimen:analyze');
        assert.equal((await sql.get("select stage_kind from core_ai_run_stages_v1 where id='upgrade-stage'"))?.stage_kind, 'custom_stage:v1');
        // Migration 247 opens ai_scope_items.item_kind while keeping its index and public view valid.
        await sql.run(
          "insert or ignore into ai_scope_items(id,run_id,ordinal,item_kind,object_id,parent_object_id,content_sha256,object_revision,snapshot_hash,created_at) values('upgrade-scope','upgrade-run',0,'specimen:item','sp-1',null,null,1,?1,'upgrade-time')",
          ['1'.repeat(64)],
        );
        await assert.rejects(sql.run(
          "insert into ai_scope_items(id,run_id,ordinal,item_kind,object_id,parent_object_id,content_sha256,object_revision,snapshot_hash,created_at) values('bad-scope','upgrade-run',1,'not a kind','sp-2',null,null,null,?1,'upgrade-time')",
          ['2'.repeat(64)],
        ));
        assert.equal((await sql.get("select item_kind from core_ai_scope_items_v1 where id='upgrade-scope'"))?.item_kind, 'specimen:item');
        // Migration 248 upgrades project_items with typed opaque item_kind (default 'source') and publishes it on core_project_members_v1.
        assert.deepEqual(
          await sql.get("select project_id, item_id, added_at, item_kind from core_project_members_v1 where project_id='upgrade-proj' and item_id='legacy-member' and item_kind='source'"),
          {project_id: 'upgrade-proj', item_id: 'legacy-member', added_at: '2026', item_kind: 'source'},
        );
        await sql.exec("insert or ignore into project_items(project_id, item_kind, item_id, added_at) values ('upgrade-proj', 'specimen:card', 'legacy-member', '2026-next')");
        await assert.rejects(sql.exec("insert into project_items(project_id, item_kind, item_id, added_at) values ('upgrade-proj', 'not a kind', 'x', '2026')"));
        assert.equal((await sql.get("select count(*) as count from core_project_members_v1 where project_id='upgrade-proj' and item_id='legacy-member'"))?.count, 2);
        assert.equal((await sql.get("select count(*) as count from sqlite_master where type='index' and name in ('project_items_item_idx','project_items_kind_item_idx')"))?.count, 2);
        // Migration 249 opens ai_candidates.candidate_kind and schema_version >= 1 while keeping its index and public view valid.
        await sql.run(
          "insert or ignore into ai_evidence_bundles(id,run_id,scope_hash,retrieval_config_version,validation_status,created_at) values('upgrade-bundle','upgrade-run',?1,'v1','valid','upgrade-time')",
          ['0'.repeat(64)],
        );
        await sql.run(
          "insert or ignore into ai_candidates(id,run_id,evidence_bundle_id,candidate_kind,schema_version,current_revision,review_state,validation_status,original_payload_hash,created_at,updated_at) values('upgrade-candidate','upgrade-run','upgrade-bundle','specimen:summary_v1',2,1,'unreviewed','valid',?1,'upgrade-time','upgrade-time')",
          ['3'.repeat(64)],
        );
        await assert.rejects(sql.run(
          "insert into ai_candidates(id,run_id,evidence_bundle_id,candidate_kind,schema_version,current_revision,review_state,validation_status,original_payload_hash,created_at,updated_at) values('bad-candidate','upgrade-run','upgrade-bundle','not a kind',1,1,'unreviewed','valid',?1,'upgrade-time','upgrade-time')",
          ['4'.repeat(64)],
        ));
        assert.equal((await sql.get("select candidate_kind from core_ai_candidates_v1 where id='upgrade-candidate'"))?.candidate_kind, 'specimen:summary_v1');
        assert.equal((await sql.get("select count(*) as count from sqlite_master where type='index' and name='ai_candidates_review_idx'"))?.count, 1);
      });
    } finally {await store.sharedAgentConnection().close();}
  }
});
