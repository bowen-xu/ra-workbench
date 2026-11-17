// Direct port: storage_migration_tests/agent_change_sets.rs.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import sqlite3 from '@appthreat/sqlite3';
import type {Connection} from '../../services/core/src/storage/connection.mts';
import {migrateThrough,count,value} from './data-migration-original-fixture.mts';
import {changeSetFixture,addFile} from './data-migration-original-change-set-fixture.mts';
test('proposal_sides_retain_objects_until_last_reference_and_deletion_has_grace',async()=>{
 const db=await changeSetFixture();await addFile(db,'first.tex');await addFile(db,'second.tex');assert.equal(await count(db,'content_object_gc_candidates'),0);assert.equal(await value(db,"select count(*) from content_object_references where owner_kind='agent_change_set'"),4);await assert.rejects(db.run('delete from content_objects'));
 await db.run("update agent_change_sets set status='rejected'");assert.equal(await count(db,'content_object_gc_candidates'),0);await db.run("delete from agent_change_set_files where relative_path='first.tex'");assert.equal(await count(db,'content_object_gc_candidates'),0);await db.run('delete from agent_change_sets');assert.equal(await count(db,'content_object_gc_candidates'),2);assert.equal(await value(db,'select min(julianday(not_before)-julianday(unreferenced_since))>=30 from content_object_gc_candidates'),1);await db.close();
});
test('proposal_rollback_keeps_gc_state_and_frozen_metadata_rejects_updates',async()=>{
 const db=await changeSetFixture();await db.exec('begin;');await addFile(db,'main.tex');await db.exec('rollback;');assert.equal(await count(db,'content_object_gc_candidates'),2);assert.equal(await count(db,'agent_change_set_files'),0);await addFile(db,'main.tex');await assert.rejects(db.run('update agent_change_sets set inventory_hash=?1','e'.repeat(64)));await assert.rejects(db.run("update agent_change_set_files set source_json='{}'"));
 await assert.rejects(db.run("insert into agent_change_set_files(change_set_id,relative_path) values('set','missing')"));await assert.rejects(db.run("insert into agent_change_set_files(change_set_id,relative_path,after_sha256) values('set','invalid',?1)",'b'.repeat(64)));await db.run("delete from agent_conversations where id='c'");assert.equal(await count(db,'agent_change_sets'),0);assert.equal(await count(db,'content_object_gc_candidates'),2);await db.close();
});
