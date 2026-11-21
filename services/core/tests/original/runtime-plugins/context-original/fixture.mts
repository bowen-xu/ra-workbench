import {join as joinFixturePath} from 'node:path';
import {testRepositoryRoot} from '../../../../src/runtime/test-repository.mts';
import type {SnapshotProjectionV1} from '@research-assistant/workbench-backend-sdk/paper-context';
import type {MutableDto} from '../../serde-value.mts';
/** Original controlled context-metadata/paper-context/reading-evidence fixtures. */
import assert from 'node:assert/strict';
import {mkdir, writeFile, copyFile} from 'node:fs/promises';
import {join} from 'node:path';
import {openDatabase} from '../../notes/document-save-fixture.mts';
import type {Connection} from '../../../../src/storage/connection.mts';
import {RuntimePluginCatalog} from '../../../../src/runtime-plugins/index.mts';
import {ContextMetadataResources} from '../../../../src/runtime-plugins/context-metadata.mts';
import {PaperContextResources} from '../../../../src/runtime-plugins/literature-context.mts';
import {ReadingEvidenceResources} from '../../../../src/runtime-plugins/reading-evidence.mts';
import {name} from '../../../../src/runtime-plugins/literature-context/specs.mts';
import {migrate} from '../../../../src/storage/testing-migrations.mts';
import {TempDir} from '../general-original/fixture.mts';
export {failure} from '../general-original/fixture.mts';
export {scalar, rowValues} from '../../sqlite-values.mts';
export {json, object} from '../../ai/provider-original/fixture.mts';
export async function rejected(operation: Promise<unknown>): Promise<unknown> {try {await operation;} catch (error) {return error;} return assert.fail('original operation must fail');}
export async function packageFixture(files: readonly string[]) {
  const root = await TempDir.new(), directory = join(root.path, 'literature'); await mkdir(join(directory, 'data'), {recursive: true});
  await writeFile(join(directory, 'manifest.json'), '{"id":"literature_library","entry":"entry.js","styles":[]}'); await writeFile(join(directory, 'entry.js'), 'export {};');
  const source = joinFixturePath(testRepositoryRoot(), 'tests/fixtures/native-resources-v1/literature/'); for (const file of files) await copyFile(join(source, file), join(directory, 'data', file));
  const catalog = new RuntimePluginCatalog(root.path), package_ = (await catalog.discover()).packages[0]; assert.ok(package_); return {root, catalog, package: package_, directory, async [Symbol.asyncDispose]() {await root[Symbol.asyncDispose]();}};
}
export async function metadataPackage() {return packageFixture(['header', 'creators', 'identifiers'].map(name => `context-metadata-${name}.v1.sql`));}
export async function evidenceResources() {const fixture = await packageFixture(['reading-evidence-snapshot-hash.v1.sql', 'reading-evidence-snapshot-rows.v1.sql']); return {...fixture, resources: await ReadingEvidenceResources.load(fixture.catalog, fixture.package)};}
export async function contextResources() {
  const files = [...Array.from({length: 15}, (_, id) => `paper-context-${name(id)}.v1.sql`), ...['preview-header', 'preview-items-budget', 'preview-attachments-budget', 'session-latest', 'session-summary'].map(name => `paper-context-${name}.v1.sql`), ...['snapshot-hash', 'snapshot-rows'].map(name => `reading-evidence-${name}.v1.sql`)];
  const fixture = await packageFixture(files); return {...fixture, resources: await PaperContextResources.load(fixture.catalog, fixture.package)};
}
export async function metadataDatabase() {
  const db = await openDatabase(':memory:'); await db.exec("create table bibliographic_items(\n            id text primary key,title text,item_type text,abstract_text text,\n            issued_year integer,container_title text,volume text,issue text,\n            pages text,url text,language text,bibtex_key text,\n            archived_at text,trashed_at text);\n        create table creators(id text primary key,family_name text,given_name text,literal_name text);\n        create table item_creators(item_id text,creator_id text,role text,position integer);\n        create table identifiers(id text primary key,item_id text,kind text,display_value text);\n        insert into bibliographic_items(id,title,item_type,issued_year,volume,language,bibtex_key)\n            values('paper','题录 Ω','article',2026,'','zh','key');\n        insert into creators values('second','B','Given',''),('first','','','机构');\n        insert into item_creators values('paper','second','editor',2),('paper','first','author',1);\n        insert into identifiers values('2','paper','doi','second'),('1','paper','doi','first'),('0','paper','url','url');"); return db;
}
export async function snapshotDatabase() {
  const db = await openDatabase(':memory:'); await db.exec("create table paper_context_snapshots(id,paper_id,context_hash);create table paper_context_items(snapshot_id,context_item_id,attachment_id,content_sha256,page_index,text_content,table_json);create table attachments(id,content_sha256);create table ai_evidence_bundles(id,run_id);insert into paper_context_snapshots values('snapshot','paper','original-hash');insert into attachments values('present','current-sha');insert into paper_context_items values('snapshot','b','missing','frozen-b',null,null,'{\"b\":2}');insert into paper_context_items values('snapshot','a','present','frozen-a',-2,'Original exact text','ignored table');"); return db;
}
export async function contextDatabase() {
  const db = await openDatabase(':memory:'); await migrate(db); await db.exec("insert into bibliographic_items(id,item_type,title,created_at,updated_at)values('paper','journalArticle','Fixture','now','now');");
  await db.run("insert into content_objects(sha256,relative_path,mime_type,byte_size,created_at)values(?1,'fixture.pdf','application/pdf',1,'now')", ['a'.repeat(64)]);
  await db.run("insert into attachments(id,item_id,content_sha256,display_name,created_at)values('attachment','paper',?1,'fixture.pdf','now')", ['a'.repeat(64)]);
  await db.run("insert into docling_parse_runs(id,item_id,attachment_id,content_sha256,service_base_url,docling_status,parse_status,json_content,raw_response,created_at,finished_at)values('parse','paper','attachment',?1,'http://127.0.0.1:1','success','success',' {\"texts\": []} ','{}','now','now')", ['a'.repeat(64)]); return db;
}
export function projection(): MutableDto<SnapshotProjectionV1> {return {contextSchemaVersion: 1n, contextHash: 'c'.repeat(64), snapshotId: `paper-context-${'c'.repeat(64)}`, attachments: [{attachmentId: 'attachment', contentSha256: 'a'.repeat(64), parseRunId: 'parse', ordinal: 0n}],
  items: ['one', 'two'].map(id => ({id, attachmentId: 'attachment', contentSha256: 'a'.repeat(64), parseRunId: 'parse', rawRef: `#/texts/${id}`, kind: 'text', label: null, pageIndex: 0, regions: [], charspan: null, sourceTextHash: null, text: id, tableJson: null, imageContentSha256: null}))};}
export async function insert(resources: PaperContextResources, db: Connection, value: ReturnType<typeof projection>) {const captured = await resources.captureSnapshot(db, value); return resources.applySnapshot(db, 'paper', value, captured, null);}
