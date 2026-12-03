import assert from 'node:assert/strict';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import type {TestContext} from 'node:test';
import type {DataValue} from '@research-assistant/workbench-backend-sdk/data';
import sqlite3 from '@appthreat/sqlite3';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {AppStore} from '../../src/storage/app-store.mts';
import {AsyncRwLock} from '../../src/storage/synchronization.mts';
import {Database} from '../../src/data-interface/database.mts';
import {RuntimePluginCatalog, type RuntimePluginPackage} from '../../src/runtime-plugins/index.mts';
import {AttachmentResources} from '../../src/runtime-plugins/literature-attachments/resources.mts';
import {PdfImportResources, type ImportRollback} from '../../src/runtime-plugins/literature-pdf-import/resources.mts';
import {ImportJobsResources} from '../../src/runtime-plugins/literature-import-jobs/resources.mts';
import {CatalogResources} from '../../src/runtime-plugins/literature-catalog/data.mts';
import {SaveResources} from '../../src/runtime-plugins/literature-catalog/save.mts';
import {PdfStorage} from '../../src/runtime-plugins/literature-pdf-import/execute.mts';

/** Synthetic column-compatible schema; actual fixed resources, SQLite, AppStore and file owners execute. */
export async function fixture(t: TestContext) {
  const parent = path.resolve('.tmp/tests/attachment-pdf-execution'); await mkdir(parent, {recursive: true});
  const directory = await mkdtemp(path.join(parent, 'case-')), objects = path.join(directory, 'objects'); await mkdir(objects);
  const db = await sqlite3.open(':memory:'); db.configure('integerMode', 'bigint');
  t.after(async () => {db.authorizer(null); if (db.inTransaction) await db.exec('ROLLBACK'); await db.close(); await rm(directory, {recursive: true, force: true});});
  await db.exec(`PRAGMA foreign_keys=ON;
CREATE TABLE bibliographic_items(id TEXT PRIMARY KEY, archived_at TEXT, trashed_at TEXT);
INSERT INTO bibliographic_items(id) VALUES('item'),('other');
CREATE TABLE content_objects(sha256 TEXT PRIMARY KEY,relative_path TEXT,mime_type TEXT,byte_size INTEGER,created_at TEXT);
CREATE TABLE attachments(id TEXT PRIMARY KEY,item_id TEXT REFERENCES bibliographic_items(id) ON DELETE CASCADE,content_sha256 TEXT,display_name TEXT,source_path TEXT,created_at TEXT);
CREATE VIEW content_object_references AS SELECT content_sha256 FROM attachments;
CREATE TABLE duplicate_candidates(id TEXT PRIMARY KEY,left_item_id TEXT,right_item_id TEXT,reason TEXT,confidence REAL,created_at TEXT,decision TEXT);
CREATE TABLE reading_states(item_id TEXT,attachment_id TEXT PRIMARY KEY REFERENCES attachments(id) ON DELETE CASCADE,page_index INTEGER,zoom REAL,view_state_json TEXT,updated_at TEXT);
CREATE TABLE full_text_index_jobs(attachment_id TEXT PRIMARY KEY,state TEXT,page_count INTEGER,error_message TEXT,updated_at TEXT);
CREATE TABLE attachment_page_texts(attachment_id TEXT,page_index INTEGER,page_text TEXT);
CREATE TABLE literature_search(item_id TEXT PRIMARY KEY,full_text TEXT);
INSERT INTO literature_search VALUES('item',''),('other','');
CREATE TABLE import_jobs(id TEXT PRIMARY KEY,state TEXT,source_kind TEXT,total_count INTEGER,completed_count INTEGER DEFAULT 0,cancellation_requested INTEGER DEFAULT 0,created_at TEXT,updated_at TEXT);
CREATE TABLE import_results(id TEXT PRIMARY KEY,job_id TEXT,input_label TEXT,state TEXT,raw_input TEXT,item_id TEXT,error_message TEXT,created_at TEXT,updated_at TEXT);
CREATE TABLE fixture_dependents(item_id TEXT, kind TEXT);
CREATE TABLE docling_parse_runs(id TEXT PRIMARY KEY, item_id TEXT, attachment_id TEXT);
CREATE TABLE browser_capture_attachments(scope TEXT, session_id TEXT, external_id TEXT, item_id TEXT, attachment_id TEXT);
CREATE TABLE source_anchors(id TEXT PRIMARY KEY, attachment_id TEXT, item_id TEXT);
CREATE TABLE ai_evidence_items(id TEXT PRIMARY KEY, anchor_id TEXT);`);
  const key = 'e'.repeat(64), manifest = {id: 'source_fixture'}, selected: RuntimePluginPackage = {packageKey: key, manifest};
  const catalog = new RuntimePluginCatalog(path.join(directory, 'unused-native-packages')), used: string[] = [];
  Object.assign(catalog, {async resource(actual: string, name: string) {
    assert.equal(actual, key); used.push(name);
    if (name === 'manifest.json') return {bytes: encodeJsonValue(manifest)};
    assert.match(name, /^data\/[a-z0-9.-]+\.sql$/u);
    return {bytes: await readFile(path.resolve('tests/fixtures/native-resources-v1/literature', name.slice(5)))};
  }});
  const attachments = await AttachmentResources.load(catalog, selected), pdf = await PdfImportResources.load(catalog, selected);
  const jobs = await ImportJobsResources.load(catalog, selected), reads = await CatalogResources.load(catalog, selected), writes = await SaveResources.load(catalog, selected);
  const shared = Database.forCompatibilityFixture(db), retained = new Set<string>();
  // Inject only the shared owners used here; no startup, domain selection or real data lookup.
  const constructed: unknown = Reflect.construct(AppStore, [{dataDirectory: directory, agentConfigurationDirectory: path.join(directory, 'config')}, {}, {connection: shared, contentIo: new AsyncRwLock(), retained}]);
  assert.ok(constructed instanceof AppStore); const store = constructed;
  let recoveries = 0;
  t.mock.method(store, 'connection', async () => {
    const guard = await shared.lock(), original = guard.requireRecovery.bind(guard);
    guard.requireRecovery = () => {recoveries++; original();}; return guard;
  });
  const filename = path.join(directory, 'synthetic.pdf'), bytes = Buffer.from('%PDF-1.7\nsynthetic Core attachment fixture\n%%EOF\n'); await writeFile(filename, bytes);
  // A synthetic owner of rows that refer to an import's item. A `ref` row keeps the item; an `own` row goes with it.
  const owner: {failure: unknown} = {failure: undefined}, id = (item: DataValue): string => item.kind === 'text' ? item.value : '';
  const rollback: ImportRollback = {
    async referred(db, item) {if (owner.failure !== undefined) throw owner.failure; return Boolean((await db.get("select exists(select 1 from fixture_dependents where item_id=?1 and kind='ref') as present", [id(item)]))?.present);},
    async forget(tx, item) {if (owner.failure !== undefined) throw owner.failure; await tx.run("delete from fixture_dependents where item_id=?1 and kind='own'", [id(item)]);}
  };
  return {db, directory, objects, filename, bytes, key, catalog, used, store, retained, attachments, pdf, jobs, writes, reads, owner, rollback,
    storage: new PdfStorage(store, pdf, jobs, reads, writes, attachments, rollback), recoveries: () => recoveries};
}
