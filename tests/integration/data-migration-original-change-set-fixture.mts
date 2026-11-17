import sqlite3 from '@appthreat/sqlite3';
import type {Connection} from '../../services/core/src/storage/connection.mts';
import {migrateThrough} from './data-migration-original-fixture.mts';
export async function changeSetFixture(): Promise<Connection>{
 const db=await sqlite3.open(':memory:');await migrateThrough(db,80);await db.exec("insert into research_projects(id,title,summary,created_at) values('p','p','','now');insert into manuscripts(id,project_id,title,created_at,updated_at) values('m','p','m','now','now');insert into agent_conversations(id,title) values('c','c');insert into agent_submissions(conversation_id,request_id,turn_id,context_snapshot_id,schema_version,input_json) values('c','r','t','s',1,'{}');");
 for(const hash of ['a'.repeat(64),'b'.repeat(64)]){await db.run("insert into content_objects(sha256,relative_path,mime_type,byte_size,created_at) values(?1,?1,'application/octet-stream',0,'now')",hash);await db.run("update content_object_gc_candidates set unreferenced_since='old',not_before='old' where content_sha256=?1",hash);}
 await db.run("insert into agent_change_sets(id,conversation_id,request_id,turn_id,context_snapshot_id,manuscript_id,lease_id,manifest_hash,inventory_hash,schema_version) values('set','c','r','t','s','m','lease',?1,?2,1)",'c'.repeat(64),'d'.repeat(64));return db;
}
export async function addFile(db: Connection,filename: string): Promise<void>{await db.run("insert into agent_change_set_files(change_set_id,relative_path,before_sha256,after_sha256,before_executable,after_executable,source_json) values('set',?1,?2,?3,0,0,'{}')",filename,'a'.repeat(64),'b'.repeat(64));}
