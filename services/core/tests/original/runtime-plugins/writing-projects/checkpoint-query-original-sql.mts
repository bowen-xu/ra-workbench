/** Exact original Catalog Query / Checkpoint / Citation / directory read / asset SQL. */
const resources = {
  "query": [
    "update manuscript_files set modified_at='2026-11-09T00:00:00.000Z' where manuscript_id=?1 and relative_path=?2",
    "update writing_note_catalog_state set generation=generation+1 where id=1",
    "update writing_note_catalog_state set projection_version='other' where id=1",
    "update writing_note_catalog set updated_ms=null where manuscript_id=?1",
    "update writing_note_catalog_state set projection_version='writing-note-text/v1' where id=1",
    "update writing_note_catalog set updated_ms=1794182400000",
    "update writing_note_catalog set state='error',error_cause='synthetic issue' where manuscript_id=?1 and relative_path='notes/标题1.ranote'",
    "update manuscript_files set modified_at='2026-11-09T00:00:00.000Z'",
    "select count(*) from manuscripts",
    "select generation from writing_note_catalog_state",
    "select synthetic"
  ],
  "checkpoints": [
    "select revision,checkpoint_json from writing_document_checkpoints where manuscript_id=?1",
    "select count(*) from manuscript_citation_key_writes",
    "select count(*) from writing_document_checkpoints",
    "create temp trigger checkpoint_failure before insert on writing_document_checkpoints begin select raise(fail,'PRIVATE_CHECKPOINT_FAILURE');end;",
    "select count(*) from writing_document_checkpoints",
    "drop trigger checkpoint_failure",
    "select count(*) from writing_document_checkpoints",
    "update writing_document_checkpoints set checkpoint_json='{}' where relative_path='a.tex'",
    "alter table writing_document_checkpoints rename to checkpoint_fixture_rows;create view writing_document_checkpoints as select manuscript_id,relative_path,revision,checkpoint_json_gate(relative_path,checkpoint_json) as checkpoint_json,updated_at from checkpoint_fixture_rows;"
  ],
  "race": [
    "update writing_document_checkpoints set revision=2,checkpoint_json=?3 where manuscript_id=?1 and relative_path=?2 and revision=1"
  ],
  "citations": [
    "insert into bibliographic_items(id,item_type,title,created_at,updated_at) values(?1,'journalArticle',?1,'now','now')",
    "insert into citation_bindings(manuscript_id,source_item_id,citation_key,bibtex_entry,state,pinned_at,updated_at) values(?1,?2,?3,?4,'active','pinned','updated')",
    "insert into managed_bibliographies(manuscript_id,relative_path,content_hash,generated_at,status) values(?1,'refs/原文.bib',null,null,'conflict')",
    "insert into citation_bindings(manuscript_id,source_item_id,citation_key,bibtex_entry,state,pinned_at,updated_at) values(?1,'source','Key','full bibtex','active','pinned','updated')",
    "insert into managed_bibliographies(manuscript_id,relative_path,content_hash,generated_at,status) values(?1,'refs.bib',null,null,'ready')",
    "insert into bibliographic_items(id,item_type,title,created_at,updated_at) values('source','journalArticle','Synthetic','now','now')"
  ],
  "directory": [
    "insert into writing_sessions values(?1,'[\"chapters/a.tex\"]','chapters/a.tex','{}','{}','old')",
    "update writing_sessions set layout_state_json='{\"concurrent\":true}' where manuscript_id=?1",
    "select count(*) from manuscript_files where relative_path='chapters/a.tex'",
    "select layout_state_json from writing_sessions where manuscript_id=?1"
  ],
  "asset_catalog": [
    "update writing_note_catalog set state='error',error_cause='synthetic prior error'\n                 where manuscript_id=?1 and relative_path=?2",
    "select note_id,state,search_text from writing_note_catalog\n             join writing_note_catalog_body using(manuscript_id,relative_path)\n             where manuscript_id=?1 and relative_path=?2",
    "select search_text from writing_note_catalog_body where manuscript_id=?1 and relative_path=?2",
    "select search_text from writing_note_catalog_body"
  ],
  "asset_unknown": [
    "create trigger reject_asset after insert on manuscript_files when new.file_kind='other' begin select raise(fail,'synthetic asset failure'); end;",
    "select count(*) from manuscript_files where file_kind='other'"
  ]
} as const;
export function sql(source: keyof typeof resources, index: number): string {const value: string | undefined = resources[source][index]; if (value === undefined) throw new Error('original SQL identity missing'); return value;}
