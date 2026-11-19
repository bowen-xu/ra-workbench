import type {TestContext} from 'node:test';
import {fixture as base} from './duplicate-read-policies-fixture.mts';
import {DatabaseGuard} from '../../src/data-interface/database.mts';
import {CatalogResources} from '../../src/runtime-plugins/literature-catalog/data.mts';
import {SaveResources} from '../../src/runtime-plugins/literature-catalog/save.mts';
import {MetadataResources} from '../../src/runtime-plugins/literature-metadata/resources.mts';
import {apply} from '../../src/runtime-plugins/literature-metadata/execute.mts';
import {MetadataPreparationV1Serde, type MetadataPreparationV1} from '@research-assistant/workbench-backend-sdk/metadata';
import type {CatalogSaveItem, CatalogSavePlan, CatalogDraft} from '@research-assistant/workbench-backend-sdk/catalog-save';

/** Synthetic column-compatible tables, real fixed SQL/FTS and explicit public Native DTOs. No deployed migration or planner acceptance. */
export async function fixture(t: TestContext) {
  const f = await base(t);
  await f.db.exec(`
CREATE TABLE bibliographic_items(id TEXT PRIMARY KEY,item_type TEXT,title TEXT,abstract_text TEXT,issued_year INTEGER,container_title TEXT,conference_name TEXT,proceedings_title TEXT,place TEXT,volume TEXT,issue TEXT,pages TEXT,url TEXT,language TEXT,bibtex_key TEXT,raw_bibtex TEXT,reading_status TEXT DEFAULT 'unread',created_at TEXT,updated_at TEXT,archived_at TEXT,trashed_at TEXT);
CREATE TABLE creators(id TEXT PRIMARY KEY,family_name TEXT,given_name TEXT,literal_name TEXT);
CREATE TABLE item_creators(item_id TEXT,creator_id TEXT,role TEXT,position INTEGER);
CREATE TABLE identifiers(id TEXT PRIMARY KEY,item_id TEXT,kind TEXT,normalized_value TEXT,display_value TEXT);
CREATE TABLE tags(id TEXT PRIMARY KEY,name TEXT UNIQUE);
CREATE TABLE item_tags(item_id TEXT,tag_id TEXT);
CREATE TABLE attachments(id TEXT PRIMARY KEY,item_id TEXT,display_name TEXT,content_sha256 TEXT,created_at TEXT);
CREATE TABLE content_objects(sha256 TEXT PRIMARY KEY,mime_type TEXT,byte_size INTEGER);
CREATE TABLE attachment_page_texts(attachment_id TEXT,page_text TEXT);
CREATE TABLE project_items(project_id TEXT,item_id TEXT,added_at TEXT);
CREATE TABLE metadata_provenance(item_id TEXT,field_name TEXT,source_kind TEXT,source_reference TEXT,confirmed_by_user INTEGER,updated_at TEXT,PRIMARY KEY(item_id,field_name));
CREATE VIRTUAL TABLE literature_search USING fts5(item_id UNINDEXED,title,creators,identifiers,tags,full_text);
CREATE TABLE duplicate_candidates(id TEXT PRIMARY KEY,left_item_id TEXT,right_item_id TEXT,reason TEXT,confidence REAL,created_at TEXT,decision TEXT,decided_at TEXT);
CREATE TABLE metadata_candidates(id TEXT PRIMARY KEY,state TEXT,decided_at TEXT);
CREATE TABLE import_results(id TEXT PRIMARY KEY,job_id TEXT,state TEXT,item_id TEXT,updated_at TEXT);
CREATE TABLE import_jobs(id TEXT PRIMARY KEY,state TEXT,cancellation_requested INTEGER,completed_count INTEGER,total_count INTEGER,updated_at TEXT);
INSERT INTO metadata_candidates VALUES('candidate','pending',NULL);
INSERT INTO import_results VALUES('result','job','pending',NULL,NULL);
INSERT INTO import_jobs VALUES('job','pending',0,0,1,NULL);
INSERT INTO duplicate_candidates(id,left_item_id,right_item_id) VALUES('candidate','left','right');
`);
  const package_ = {packageKey: f.key, manifest: {id: 'literature_library'}};
  const metadata = await MetadataResources.load(f.catalog, package_), catalog = await CatalogResources.load(f.catalog, package_), save = await SaveResources.load(f.catalog, package_);
  let recoveries = 0; const guard = new DatabaseGuard(f.db, undefined, () => {}, Promise.resolve());
  t.mock.method(guard, 'requireRecovery', () => {recoveries++;}); t.after(() => guard.close());
  function run(preparation: MetadataPreparationV1) {
    MetadataPreparationV1Serde.decode(MetadataPreparationV1Serde.encode(preparation));
    return apply(guard, metadata, catalog, save, preparation);
  }
  return {...f, metadata, catalogReads: catalog, save, guard, run, recoveries: () => recoveries};
}

export function fullPlan(): Extract<MetadataPreparationV1, {kind: 'fullApply'}> {
  const item: CatalogSaveItem = {id: 'item', itemType: 'journalArticle', title: 'Synthetic paper', abstractText: '', issuedYear: 2025, containerTitle: '', conferenceName: '', proceedingsTitle: '', place: '', volume: '', issue: '', pages: '', url: '', language: '', bibtexKey: '', rawBibtex: null};
  const draft: CatalogDraft = {...item, doi: '', creators: [], tags: [], sourceKind: 'doi'};
  const save: CatalogSavePlan = {item, creators: [], doi: null, tags: [], provenance: {fields: ['title'], sourceKind: 'user', confirmedByUser: true}, duplicates: {normalizedTitle: 'synthetic paper', doiReason: 'doi', doiConfidence: 1, titleReason: 'normalized_title_year', titleConfidence: 0.72}};
  return {kind: 'fullApply', plan: {input: {candidateId: 'candidate', header: {itemId: 'item', sourceKind: 'doi', sourceReference: 'synthetic reference', importResultId: 'result'}, candidate: draft, draft, candidateNormalizedDoi: '', doi: {display: '', normalized: ''}}, save: {kind: 'planned', plan: save}, fieldSources: [{fieldName: 'title', provenance: {sourceKind: 'doi', sourceReference: 'synthetic reference', confirmedByUser: true}}]}};
}
