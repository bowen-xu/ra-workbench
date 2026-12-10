// Original notes/tests.rs::insert_reading_fixture; actual migrated SQLite only.
import {randomUUID} from 'node:crypto';
import type {Connection} from '../../../src/storage/connection.mts';
import {jsonString} from '../../../src/notes/sql-values.mts';
export {migratedConnection, insertSourceFixture} from './document-save-fixture.mts';
export async function insertReadingFixture(db: Connection, alias: string, body: string): Promise<string> {
  const pageId = randomUUID(); await db.run("insert into note_pages(id,title,created_at,updated_at) values(?1,'Retained paper','now','now')", [pageId]);
  await db.run('insert into reading_note_page_map(legacy_id,page_id) values(?1,?2)', [alias, pageId]);
  await db.run("insert into note_blocks(id,scope_kind,page_id,block_type,content_json,plain_text,created_at,updated_at) values(?1,'page',?2,'paragraph',?3,?4,'now','now')", [randomUUID(), pageId, jsonString({kind: 'inline', items: [{type: 'text', text: body, styles: []}]}), body]);
  await db.run("insert into reading_note_sources(block_id,page_id,note_type,color,paper_id_snapshot,paper_title_snapshot,attachment_id_snapshot,attachment_name_snapshot,content_sha256,page_index,rects_json,quote_exact,quote_prefix,quote_suffix,locator_version,created_at,updated_at) values(?1,?2,'annotation','#f4cf65','missing-paper','Retained paper title','missing-attachment','',?3,2,'[]','Original quoted evidence','Before','After',1,'now','now')", [alias, pageId, 'a'.repeat(64)]); return pageId;
}
