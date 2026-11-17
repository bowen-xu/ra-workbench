// Original storage_migration_tests/hook_spill_receipts.rs fixture and queries.
import sqlite3 from '@appthreat/sqlite3';
import type {Connection} from '../../services/core/src/storage/connection.mts';
import {backfillMigrationChecksums} from '../../services/core/src/storage/integrity.mts';
import {migrateThrough} from './data-migration-original-fixture.mts';
export async function hookFixture(file:string){const db=await sqlite3.open(file);await migrateThrough(db,146);await backfillMigrationChecksums(db);await db.exec("insert into note_pages(id,title,created_at,updated_at) values('retained-page','Retained','now','now');insert into reading_note_sources(block_id,page_id,note_type,color,paper_id_snapshot,paper_title_snapshot,attachment_id_snapshot,attachment_name_snapshot,content_sha256,page_index,rects_json,quote_exact,quote_prefix,quote_suffix,locator_version,created_at,updated_at) values('retained-source','retained-page','annotation','#f4cf65','missing','Title','missing','source.pdf','aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',0,'[]','Evidence','','',1,'now','now');");return db;}
export function references(db:Connection){return db.all('select content_sha256,owner_kind,owner_id,role from content_object_references order by content_sha256,owner_kind,owner_id,role');}
export function hashes(db:Connection){return db.all('select version,sha256 from migration_checksums where version<=146 order by version');}
