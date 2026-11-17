// Direct port: storage_migration_tests/agent_workspace_discards.rs.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import {MIGRATIONS} from '../../services/core/src/storage/migrations.mts';
import {migrateThrough,count,value} from './data-migration-original-fixture.mts';
test('workspace_discard_migration_freezes_existing_baselines_without_deleting_history',async()=>{
 const db=await sqlite3.open(':memory:');await migrateThrough(db,88);await db.exec("insert into research_projects(id,title,summary,created_at) values('p','p','','now');insert into manuscripts(id,project_id,title,created_at,updated_at) values('m','p','m','now','now');insert into agent_conversations(id,title) values('c','c');insert into agent_submissions(conversation_id,request_id,turn_id,context_snapshot_id,schema_version,input_json) values('c','r','t','s',1,'{}');");
 const hash='a'.repeat(64);const baseline='{"schemaVersion":1,"fixture":"preserve exact legacy metadata"}';await db.run("insert into agent_execution_workspaces(conversation_id,request_id,turn_id,context_snapshot_id,manuscript_id,lease_id,manifest_hash,manifest_json) values('c','r','t','s','m','l',?1,?2)",hash,baseline);
 await db.run("insert into agent_change_sets(id,conversation_id,request_id,turn_id,context_snapshot_id,manuscript_id,lease_id,manifest_hash,inventory_hash,schema_version) values('proposal','c','r','t','s','m','l',?1,?1,1)",hash);
 await db.run("insert into agent_change_sets(id,conversation_id,request_id,turn_id,context_snapshot_id,manuscript_id,lease_id,manifest_hash,inventory_hash,schema_version) values('missing','c','r','t','s','m','different',?1,?2,1)",hash,'b'.repeat(64));
 const migration=MIGRATIONS.find(item=>item.version===89);assert.ok(migration);await db.transaction(tx=>tx.exec(migration.sql));assert.equal(await value(db,"select baseline_json from agent_change_sets where id='proposal'"),baseline);assert.equal(await value(db,"select baseline_json from agent_change_sets where id='missing'"),'null');assert.equal(await count(db,'agent_execution_workspaces'),1);assert.equal(await count(db,'agent_workspace_discards'),0);await assert.rejects(db.run("update agent_change_sets set baseline_json='{}'"));assert.equal(await value(db,'select count(*) from pragma_foreign_key_check'),0);await db.close();
});
