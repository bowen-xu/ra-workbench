// Original agent_proposal_applications/upgrade.rs test helpers, preserving deployed trigger bytes.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import type {Connection} from '../../services/core/src/storage/connection.mts';
import {changeSetFixture,addFile} from './data-migration-original-change-set-fixture.mts';
import {migrateChangeSetThrough,target} from './data-migration-original-proposal-fixture.mts';
export const ORIGINAL_HASH='db9b6eea85eea41d6e8658d2bf058980f0827b678815cde191bfe089b366c435',HARDENED_HASH='42f00e2d7ebec85129f493ad665cff5e13a6b22cdb4fcfff10fcc97bf9e985f5';
export const HARDENED_SQL=await readFile(new URL('../fixtures/data-migration-original/0114_hardened.sql',import.meta.url),'utf8');
export const CHECKPOINT=await readFile(new URL('../fixtures/data-migration-original/document-checkpoint-editor-receipt-v1.json',import.meta.url),'utf8');
export function originalSql(){return HARDENED_SQL.replace('    not exists(select 1 from agent_change_set_files c\n        where c.change_set_id=old.change_set_id and c.relative_path=old.relative_path\n        and c.before_sha256 is not null and c.after_sha256 is not null\n        and c.before_executable=c.after_executable) or\n','');}
export async function installDeployedDefinition(db:Connection,hardened:boolean){await db.exec('delete from migration_checksums where version > 114;delete from schema_migrations where version > 114;drop trigger agent_proposal_application_files_target_rebind;');const sql=hardened?HARDENED_SQL:originalSql(),hash=hardened?HARDENED_HASH:ORIGINAL_HASH;assert.equal(createHash('sha256').update(sql).digest('hex'),hash);await db.exec(sql);await db.run('update migration_checksums set sha256=?1 where version=114',hash);}
export async function fixture114(){const db=await changeSetFixture();for(const name of ['main.tex','other.tex'])await addFile(db,name);await migrateChangeSetThrough(db,114);await db.run("insert into agent_proposal_applications(id,change_set_id,direction) values('op','set','apply')");return db;}
export async function previousDatabase(hardened:boolean){const db=await fixture114();await target(db);await db.run("insert into manuscripts(id,project_id,title,created_at,updated_at) values('00000000-0000-4000-8000-000000000001','p','Checkpoint fixture','now','now')");await db.run("insert into writing_document_checkpoints(manuscript_id,relative_path,revision,checkpoint_json,updated_at) values('00000000-0000-4000-8000-000000000001','sections/main.tex',3,?1,'now')",CHECKPOINT);await installDeployedDefinition(db,hardened);return db;}
