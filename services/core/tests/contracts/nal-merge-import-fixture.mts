import type {TestContext} from 'node:test';
import {fixture as resources} from './duplicate-read-policies-fixture.mts';
import {register} from '../../src/data-interface/value-functions.mts';
import {Import} from '../../src/runtime-plugins/literature-nal-bootstrap/merge-import/index.mts';
/** Synthetic column-compatible tables; fixed package SQL and Core functions execute unchanged. */
export async function fixture(t: TestContext) {
  const f = await resources(t); await register(f.db);
  await f.db.exec(`
CREATE TABLE terms(id TEXT PRIMARY KEY,text TEXT,normalized_text TEXT,language TEXT,provenance_kind TEXT,revision INTEGER,created_at TEXT,updated_at TEXT);
CREATE TABLE concepts(id TEXT PRIMARY KEY,label TEXT,explanation TEXT DEFAULT '',disambiguation TEXT DEFAULT '',domain TEXT DEFAULT '',tradition TEXT DEFAULT '',period TEXT DEFAULT '',provenance_kind TEXT DEFAULT 'human_original',revision INTEGER DEFAULT 1,created_at TEXT DEFAULT 'fixture',updated_at TEXT DEFAULT 'fixture',deleted_at TEXT);
CREATE TABLE concept_terms(concept_id TEXT,term_id TEXT,relation_kind TEXT,created_at TEXT);
CREATE TABLE definition_claims(concept_id TEXT);
CREATE TABLE concept_identity_mappings(source_concept_id TEXT,canonical_concept_id TEXT);
CREATE TABLE term_usages(concept_id TEXT,anchor_id TEXT);
CREATE TABLE research_object_revisions(id TEXT PRIMARY KEY,object_kind TEXT,object_id TEXT,revision INTEGER,snapshot_json TEXT,editor_kind TEXT,change_reason TEXT,created_at TEXT);
CREATE TABLE semantic_representations(id TEXT PRIMARY KEY,subject_kind TEXT,subject_id TEXT,subject_revision INTEGER,representation_kind TEXT,namespace TEXT,language TEXT,render_version TEXT,rendered_text TEXT,input_sha256 TEXT,created_at TEXT);
CREATE TABLE embedding_records(id TEXT PRIMARY KEY,representation_id TEXT,embedding_space_id TEXT,index_generation_id TEXT,lance_table TEXT,lance_row_id TEXT,vector_encoding TEXT,status TEXT,error_code TEXT,stale_at TEXT,created_at TEXT,updated_at TEXT);
CREATE TABLE embedding_outbox_jobs(id TEXT PRIMARY KEY,embedding_record_id TEXT,attempt INTEGER,status TEXT,idempotency_key TEXT,error_code TEXT,lease_owner TEXT,lease_expires_at TEXT,finished_at TEXT,created_at TEXT);
CREATE TABLE embedding_spaces(id TEXT PRIMARY KEY,provider_id TEXT,region TEXT,model_id TEXT,model_revision TEXT,dimension INTEGER,scalar_type TEXT,distance_metric TEXT,normalization TEXT,document_input_role TEXT,query_input_role TEXT,instruction_set_version TEXT,created_at TEXT);
CREATE TABLE embedding_index_generations(id TEXT PRIMARY KEY,namespace TEXT,embedding_space_id TEXT,backend_kind TEXT,generation INTEGER,status TEXT,relative_database_path TEXT,lance_table TEXT,index_kind TEXT,config_json TEXT,created_at TEXT,activated_at TEXT);
CREATE TABLE ai_provider_settings(provider_id TEXT,enabled INTEGER,model_id TEXT,region TEXT);
CREATE TABLE nal_state(id INTEGER PRIMARY KEY,legacy_imported INTEGER,relation_semantics_version INTEGER,revision INTEGER);
INSERT INTO nal_state VALUES(1,0,0,0);
CREATE TABLE nal_concept_kinds(concept_id TEXT PRIMARY KEY,kind TEXT);
CREATE TABLE nal_statements(id TEXT PRIMARY KEY,subject TEXT,predicate TEXT,origin TEXT,UNIQUE(subject,predicate));
CREATE TABLE nal_annotations(id TEXT PRIMARY KEY,concept_id TEXT,statement_id TEXT,note_page_id TEXT);
CREATE TABLE nal_relation_rules(relation_concept_id TEXT);
CREATE TABLE concept_search(concept_id TEXT);
CREATE TABLE collections(id TEXT PRIMARY KEY,name TEXT,description TEXT,concept_id TEXT);
CREATE TABLE collection_relation_types(id TEXT PRIMARY KEY,name TEXT,inverse_name TEXT,directed INTEGER);
CREATE TABLE collection_relations(id TEXT PRIMARY KEY,source_id TEXT,target_id TEXT,type_id TEXT);
CREATE TABLE collection_memberships(item_id TEXT,collection_id TEXT);
CREATE TABLE item_relation_assignments(item_id TEXT,relation_id TEXT);
BEGIN;`);
  const io = new Import(f.db, f.merge.bootstrap, f.merge.rules);
  return {...f, io};
}
