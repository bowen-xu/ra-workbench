// Source: storage_migration_tests/text_patch_contracts.rs.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import sqlite3 from '@appthreat/sqlite3';
import {encodeJsonValue,decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {migrate} from '../../services/core/src/storage/testing-migrations.mts';
import {backfillMigrationChecksums} from '../../services/core/src/storage/integrity.mts';
import {migrateThrough,value} from './data-migration-original-fixture.mts';
import {upgradeFilename,migrationHashes} from './data-migration-original-upgrade-fixture.mts';
test('upgrade_and_reopen_preserve_applied_bytes_and_legacy_tool_contracts_without_guessing_read_owners',async()=>{
 for(const deployed of [156,157,158,161,162,163]){const file=await upgradeFilename();let db=await sqlite3.open(file);await migrateThrough(db,deployed);await backfillMigrationChecksums(db);const before=await migrationHashes(db,deployed),conversation=randomUUID(),request=randomUUID();
 await db.run("insert into agent_conversations(id,title) values(?1,'Synthetic review')",conversation);await db.run("insert into agent_submissions(conversation_id,request_id,turn_id,context_snapshot_id,schema_version,input_json) values(?1,?2,?3,?4,1,'{}')",conversation,request,randomUUID(),randomUUID());
 if(deployed>=157)await db.run("insert into agent_text_reads(conversation_id,path,version,snapshot_json) values(?1,'notes/root/old.md','old','{}')",conversation);
 await migrate(db);await db.close();db=await sqlite3.open(file);await migrate(db);assert.deepEqual(await migrationHashes(db,deployed),before);assert.equal((await db.get('select version from agent_text_tool_contracts where conversation_id=?1 and request_id=?2',conversation,request))?.version,1);
 assert.equal(await value(db,'select count(*) from agent_text_read_scopes'),0);assert.equal(await value(db,'select count(*) from agent_text_reads'),Number(deployed>=157));await db.close();}
});
test('snapshot_upgrade_preserves_latest_legacy_candidate_without_inventing_missing_generations',async()=>{
 const file=await upgradeFilename('review-upgrade.sqlite3');let db=await sqlite3.open(file);await migrateThrough(db,161);await backfillMigrationChecksums(db);const conversation=randomUUID();await db.run("insert into agent_conversations(id,title) values(?1,'Synthetic review')",conversation);
 const candidate={path:'source://synthetic',originalPath:'source://synthetic',scopeRequestId:'00000000-0000-4000-8000-000000000001',baseline:null,candidate:{pageId:'synthetic',title:'Synthetic',parentId:null,position:0n,revision:0n,status:'active',document:{schemaVersion:1n,pageId:'synthetic',blocks:[]}},imports:[]};
 await db.run("insert into agent_note_patch_candidates(conversation_id,page_id,proposal_id,generation,baseline_json,candidate_json,state) values(?1,'synthetic','old-proposal',7,'null',?2,'pending')",conversation,new TextDecoder().decode(encodeJsonValue(candidate)));await migrate(db);await db.close();db=await sqlite3.open(file);await migrate(db);
 const stored=(await db.get("select notes_json from agent_note_patch_snapshots where conversation_id=?1 and proposal_id='old-proposal' and generation=7",conversation))?.notes_json;assert.deepEqual(decodeJsonValue(new TextEncoder().encode(String(stored))),[candidate]);
 assert.equal(await value(db,'select count(*) from agent_note_patch_snapshots where generation<7'),0);assert.equal(await value(db,"select persistence_version from agent_note_patch_candidates where proposal_id='old-proposal'"),1);await db.close();
});
