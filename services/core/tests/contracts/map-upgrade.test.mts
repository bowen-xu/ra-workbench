import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, rm} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {AppStore} from '../../src/storage/app-store.mts';
import {AppStorePorts} from '../../src/storage/ports.mts';
import {MIGRATIONS} from '../../src/storage/migrations.mts';
import {sources} from '../../src/app/core-sources.mts';
import {RuntimeEvents} from '../../src/runtime-events.mts';
import {openNoteProjectionRuntime} from '../../src/notes/catalog/node-runtime.mts';
import {openFixtureConnection} from '../original/agent/sqlite-fixture-owner.mts';
import {migrateThrough} from '../original/storage-migration-fixture.mts';

/** Build a genuine SQLite database at `version`, preserving `data_runtime_state` from an existing AppStore pair. */
async function seedDeployedVersion(dbPath: string, version: number,
  runtimeState: Record<string, unknown>, seedRows: (db: Awaited<ReturnType<typeof openFixtureConnection>>) => Promise<void>): Promise<void> {
  for (const suffix of ['', '-wal', '-shm']) await rm(`${dbPath}${suffix}`, {force: true});
  const db = await openFixtureConnection(dbPath);
  try {
    await migrateThrough(db, version);
    for (const m of MIGRATIONS) {
      if (m.version > version) break;
      await db.run("insert or replace into migration_checksums(version, sha256, recorded_at) values(?1, ?2, '2026-01-01T00:00:00.000Z')", [m.version, m.sha256]);
    }
    const cols = Object.keys(runtimeState);
    if (cols.length > 0) {
      await db.run(`insert or replace into data_runtime_state(${cols.join(',')}) values(${cols.map((_, i) => `?${i + 1}`).join(',')})`, cols.map(c => runtimeState[c] as string | number | bigint | Uint8Array | null));
    }
    await seedRows(db);
  } finally {await db.close();}
}

/** A deployed v234 pair: the same physical database and log without the newer migrations. */
test('a deployed v234 database upgrades in place, keeps its data and reopens', async t => {
  const parent = resolve('.tmp/map-fixture-upgrade'); await mkdir(parent, {recursive: true});
  const root = await mkdtemp(join(parent, 'db-')); t.after(() => rm(root, {recursive: true, force: true}));
  using runtime = await openNoteProjectionRuntime();
  const paths = {dataDirectory: join(root, 'data'), agentConfigurationDirectory: join(root, 'configuration')};
  const open = () => AppStore.openWithPaths(paths, AppStorePorts.withEvents(new RuntimeEvents(() => {}), {...sources(), noteProjectionRuntime: runtime}));
  const created = await open();
  const runtimeState = (await created.query(sql => sql.get('select * from data_runtime_state where singleton=1'))) as Record<string, unknown>;
  await created.sharedAgentConnection().close();
  const deployed = MIGRATIONS.find(value => value.version === 235); assert.ok(deployed);
  const legacyTable = (suffix = '') => suffix === '' ? ['knowledge', 'maps'].join('_') : ['knowledge', 'map', suffix].join('_');
  const legacySourceTable = ['biblio', 'graphic_items'].join('');
  const legacyItemType = ['journal', 'Article'].join('');
  await seedDeployedVersion(join(paths.dataDirectory, 'research-assistant.sqlite3'), 234, runtimeState, async db => {
    await db.exec("create table upgrade_sentinel(value text not null); insert into upgrade_sentinel values('原始资料');");
    // Conversations bound and forked under the deployed definition, before migration 245 rebuilds the two tables.
    await db.exec(`insert into agent_conversations(id,title) values ('upgrade-parent','Parent'),('upgrade-child','Child'); insert into agent_conversation_bindings values ('upgrade-parent','note','original','original-time'); insert into agent_conversation_forks values ('upgrade-child','upgrade-parent','turn',5,'note','original','fork-time'); insert into research_projects(id,title,summary,created_at) values ('upgrade-proj','Project','s','2026'); insert into ${legacySourceTable}(id,item_type,title,created_at,updated_at) values ('legacy-member','${legacyItemType}','Legacy','2026','2026'); insert into project_items(project_id,item_id,added_at) values ('upgrade-proj','legacy-member','2026');`);
  });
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
        assert.equal(Number((await sql.get('select version from schema_migrations order by version desc limit 1'))?.version), 250);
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
        // Migration 250 neutralizes Core's workspace-agent tables and drops legacy renamed tables.
        const oldPrefix = ['writ', 'ing_agent_'].join('');
        const oldTrust = ['agent_', 'manu', 'script_instruction_trust'].join('');
        assert.equal((await sql.get("select count(*) as count from sqlite_master where type='table' and name in ('agent_workspace_instruction_trust','agent_workspace_file_deliveries','agent_workspace_delivery_proofs','agent_workspace_delivery_tool_calls','agent_workspace_delivery_results','agent_workspace_generations')"))?.count, 6);
        assert.equal((await sql.get("select count(*) as count from sqlite_master where type='table' and name in (?1,?2,?3,?4,?5,?6)", [oldTrust, `${oldPrefix}file_deliveries`, `${oldPrefix}delivery_proofs`, `${oldPrefix}delivery_tool_calls`, `${oldPrefix}delivery_results`, `${oldPrefix}workspace_generations`]))?.count, 0);
      });
    } finally {await store.sharedAgentConnection().close();}
  }
});

test('migration 250 preserves all workspace-agent rows, triggers, and clears reclaimed adoptions across cold reopen', async t => {
  const parent = resolve('.tmp/map-fixture-upgrade'); await mkdir(parent, {recursive: true});
  const root = await mkdtemp(join(parent, 'db250-')); t.after(() => rm(root, {recursive: true, force: true}));
  using runtime = await openNoteProjectionRuntime();
  const paths = {dataDirectory: join(root, 'data'), agentConfigurationDirectory: join(root, 'configuration')};
  const open = () => AppStore.openWithPaths(paths, AppStorePorts.withEvents(new RuntimeEvents(() => {}), {...sources(), noteProjectionRuntime: runtime}));
  // Create a genuine v249 database paired with the existing AppStore journal, seed all 11 pre-250 tables, then open to apply 250.
  const first = await open();
  const runtimeState = (await first.query(sql => sql.get('select * from data_runtime_state where singleton=1'))) as Record<string, unknown>;
  await first.sharedAgentConnection().close();
  const dbPath = join(paths.dataDirectory, 'research-assistant.sqlite3');
  const conv = '10000000-0000-4000-8000-000000000250', req = '20000000-0000-4000-8000-000000000250';
  const turn = '30000000-0000-4000-8000-000000000250', snap = '40000000-0000-4000-8000-000000000250';
  const res = '50000000-0000-4000-8000-000000000250', lease1 = '60000000-0000-4000-8000-000000000250';
  const lease2 = '61000000-0000-4000-8000-000000000250', deliv = '70000000-0000-4000-8000-000000000250';
  const item = '80000000-0000-4000-8000-000000000250', call = '81000000-0000-4000-8000-000000000250';
  const resultItem = '82000000-0000-4000-8000-000000000250', csId = '90000000-0000-4000-8000-000000000250';
  const hash64 = 'a'.repeat(64);
  const oldCol = ['manu', 'script_id'].join(''), oldDocTable = ['manu', 'scripts'].join('');
  const oldTrust = ['agent_', 'manu', 'script_instruction_trust'].join('');
  const oldPrefix = ['writ', 'ing_agent_'].join('');
  const oldCheckpoints = ['writ', 'ing_document_checkpoints'].join('');
  const oldPlugin = ['ra-', 'writ', 'ing-projects'].join('');
  await seedDeployedVersion(dbPath, 249, runtimeState, async seed => {
    await seed.run("insert into research_projects(id,title,summary,created_at) values('proj-250','P','','2026')");
    await seed.run(`insert into ${oldDocTable}(id,project_id,title,created_at,updated_at) values(?1,'proj-250','M','2026','2026')`, [res]);
    await seed.run("insert into agent_conversations(id,title) values(?1,'Conv')", [conv]);
    await seed.run("insert into agent_submissions(conversation_id,request_id,turn_id,context_snapshot_id,schema_version,input_json) values(?1,?2,?3,?4,1,'{}')", [conv, req, turn, snap]);
    await seed.run(`insert into ${oldTrust}(${oldCol},revision,granted,canonical_path,device,inode,updated_at) values(?1,3,1,'/ws','1','2','2026')`, [res]);
    await seed.run(`insert into agent_git_workspaces(id,${oldCol},repository_root,worktree_path,revision,state) values('gw-1',?1,'/repo','/wt','rev1','active')`, [res]);
    await seed.run(`insert into agent_execution_workspaces(conversation_id,request_id,turn_id,context_snapshot_id,${oldCol},lease_id,manifest_hash,manifest_json,state) values(?1,?2,?3,?4,?5,?6,?7,'{}','revoked')`, [conv, req, turn, snap, res, lease1, hash64]);
    await seed.run(`insert into agent_change_sets(id,conversation_id,request_id,turn_id,context_snapshot_id,${oldCol},lease_id,manifest_hash,inventory_hash,schema_version,status) values(?1,?2,?3,?4,?5,?6,?7,?8,?8,1,'pending')`, [csId, conv, req, turn, snap, res, lease1, hash64]);
    await seed.run(`insert into agent_workspace_discards(operation_id,conversation_id,request_id,turn_id,context_snapshot_id,${oldCol},lease_id,environment_id,manifest_hash,inventory_hash,state) values('op-d',?1,?2,?3,?4,?5,?6,'env',?7,?7,'pending')`, [conv, req, turn, snap, res, '62000000-0000-4000-8000-000000000250', hash64]);
    await seed.run(`insert into agent_deleted_workspace_gc(operation_id,conversation_id,turn_id,${oldCol},lease_id) values('op-gc',?1,?2,?3,?4)`, [conv, turn, res, lease1]);
    await seed.run(`insert into ${oldPrefix}delivery_proofs(delivery_id,conversation_id,request_id,turn_id,context_snapshot_id,${oldCol},lease_id,manifest_hash,proof_json) values(?1,?2,?3,?4,?5,?6,?7,?8,'{}')`, [deliv, conv, req, turn, snap, res, lease1, hash64]);
    await seed.run(`insert into ${oldPrefix}delivery_tool_calls(delivery_id,item_id,call_id) values(?1,?2,?3)`, [deliv, item, call]);
    await seed.run(`insert into ${oldPrefix}delivery_results(delivery_id,result_item_id) values(?1,?2)`, [deliv, resultItem]);
    await seed.run(`insert into ${oldPrefix}workspace_generations(conversation_id,request_id,generation,turn_id,context_snapshot_id,${oldCol},lease_id,manifest_hash,manifest_json,predecessor_delivery_id,state) values(?1,?2,1,?3,?4,?5,?6,?7,'{}',?8,'prepared')`, [conv, req, turn, snap, res, lease2, hash64, deliv]);
    await seed.run(`insert into plugin_data_adoptions(table_name,plugin_id,adopted_at) values(?1,?3,'2026'),(?2,?3,'2026')`, [`${oldPrefix}delivery_proofs`, oldDocTable, oldPlugin]);
    await seed.run(`insert into plugin_data_crossings(plugin_id,kind,object_name,table_name,recorded_at) values(?1,'trigger','agent_editor_restorations_admission',?2,'2026')`, [oldPlugin, oldCheckpoints]);
  });
  // Open twice (upgrade + cold reopen) and verify every migrated row, trigger, and adoption cleanup.
  for (let gen = 0; gen < 2; gen++) {
    const store = await open();
    try {
      await store.query(async sql => {
        assert.deepEqual(await sql.all('pragma foreign_key_check'), []);
        assert.equal(Number((await sql.get('select version from schema_migrations order by version desc limit 1'))?.version), 250);
        assert.equal((await sql.get('select revision from agent_workspace_instruction_trust where resource_id=?1', [res]))?.revision, 3);
        assert.equal((await sql.get('select id from agent_git_workspaces where resource_id=?1', [res]))?.id, 'gw-1');
        assert.equal((await sql.get('select lease_id from agent_execution_workspaces where resource_id=?1', [res]))?.lease_id, lease1);
        assert.equal((await sql.get('select id from agent_change_sets where resource_id=?1', [res]))?.id, csId);
        assert.equal((await sql.get('select operation_id from agent_workspace_discards where resource_id=?1', [res]))?.operation_id, 'op-d');
        assert.equal((await sql.get('select operation_id from agent_deleted_workspace_gc where resource_id=?1', [res]))?.operation_id, 'op-gc');
        assert.equal((await sql.get('select settled from agent_workspace_file_deliveries where resource_id=?1', [res]))?.settled, 0);
        assert.equal((await sql.get('select delivery_id from agent_workspace_delivery_proofs where resource_id=?1', [res]))?.delivery_id, deliv);
        assert.equal((await sql.get('select call_id from agent_workspace_delivery_tool_calls where delivery_id=?1', [deliv]))?.call_id, call);
        assert.equal((await sql.get('select result_item_id from agent_workspace_delivery_results where delivery_id=?1', [deliv]))?.result_item_id, resultItem);
        assert.equal((await sql.get('select lease_id from agent_workspace_generations where resource_id=?1', [res]))?.lease_id, lease2);
        // Reclaimed table adoption & crossing cleared; plugin-owned adoption preserved.
        assert.deepEqual((await sql.all('select table_name from plugin_data_adoptions')).map(r => r.table_name), [oldDocTable]);
        assert.deepEqual(await sql.all('select * from plugin_data_crossings'), []);
        // Triggers still enforce immutability & delete guards on renamed tables.
        await assert.rejects(sql.run("update agent_workspace_delivery_proofs set proof_json='[]' where delivery_id=?1", [deliv]));
        await assert.rejects(sql.run('delete from agent_workspace_delivery_proofs where delivery_id=?1', [deliv]));
        await assert.rejects(sql.run('delete from agent_workspace_generations where lease_id=?1', [lease2]));
      });
    } finally {await store.sharedAgentConnection().close();}
  }
});
