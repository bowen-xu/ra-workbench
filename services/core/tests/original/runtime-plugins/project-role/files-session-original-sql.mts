/** Exact original tests/status,metadata,sessions,recovery,files,file_create,file_save SQL literal bytes. */
const resources = {
  "status": [
    "select sha256,byte_size from manuscript_files where manuscript_id=?1",
    "select sha256,byte_size from manuscript_files where manuscript_id=?1",
    "create table synthetic_writing_status_prefix(value text not null);\n        create temp trigger test_writing_status_fail before update of status on manuscripts\n        begin insert into synthetic_writing_status_prefix values('committed prefix');\n        select raise(fail,'PRIVATE_STATUS_PREFIX');end;",
    "select status from manuscripts where id=?1",
    "select count(*) from synthetic_writing_status_prefix",
    "select count(*) from synthetic_writing_status_prefix",
    "create temp trigger test_writing_status_attempt before update of status on manuscripts begin select test_writing_status_attempt();end;",
    "select status from manuscripts where id=?1"
  ],
  "metadata": [
    "select relative_path from manuscript_files where manuscript_id=?1",
    "create table synthetic_metadata_prefix(value text not null);\n        create temp trigger test_metadata_fail before update of title on manuscripts\n        begin insert into synthetic_metadata_prefix values('committed prefix'); select raise(fail,'PRIVATE_METADATA_FAILURE');end;",
    "select title from manuscripts where id=?1",
    "select count(*) from synthetic_metadata_prefix",
    "update manuscripts set title=?2 where id=?1",
    "create temp trigger test_metadata_requested_write before update of title on manuscripts\n            when new.title='Requested title' begin select test_metadata_requested_write();end;",
    "update manuscripts set title='Concurrent title' where id=?1",
    "select title,updated_at from manuscripts where id=?1"
  ],
  "sessions": [
    "update writing_sessions set open_paths_json='null' where manuscript_id=?1",
    "create temp trigger test_writing_session_pause before insert on writing_sessions begin select test_writing_session_pause();end;",
    "select open_paths_json, active_path from writing_sessions where manuscript_id=?1"
  ],
  "recovery": [
    "insert into manuscript_recovery_drafts(manuscript_id,relative_path,base_sha256,content,updated_at) values(?1,?2,?3,'old',strftime('%Y-%m-%dT%H:%M:%fZ','now',?4))",
    "insert into manuscript_recovery_drafts(manuscript_id,relative_path,base_sha256,content,updated_at) values(?1,'expired.tex',?2,'expired',strftime('%Y-%m-%dT%H:%M:%fZ','now','-31 days'))",
    "select count(*) from manuscript_recovery_drafts",
    "select count(*) from manuscript_recovery_drafts where relative_path='expired.tex'",
    "select title from manuscripts",
    "insert into manuscript_recovery_drafts(manuscript_id,relative_path,base_sha256,content,updated_at) values(?1,'expired.tex',?2,'old',strftime('%Y-%m-%dT%H:%M:%fZ','now','-31 days'))",
    "create table synthetic_recovery_prefix(value text not null);\n        create temp trigger test_recovery_expire_fail before delete on manuscript_recovery_drafts\n        begin insert into synthetic_recovery_prefix values('prefix');select raise(fail,'PRIVATE_RECOVERY_FAILURE');end;",
    "select count(*) from synthetic_recovery_prefix"
  ],
  "files": [
    "insert into manuscript_files(manuscript_id,relative_path,file_kind,byte_size,sha256,modified_at) values(?1,?2,'tex',?3,?4,'original')",
    "insert into manuscript_citation_key_writes values(?1,?2) on conflict(manuscript_id) do update set payload_json=excluded.payload_json",
    "select sha256,file_kind,byte_size from manuscript_files where manuscript_id=?1 and relative_path='main.tex'",
    "select count(*) from manuscript_citation_key_writes",
    "select count(*) from manuscript_citation_key_writes",
    "create table synthetic_redo_prefix(value text);create temp trigger test_redo_index_fail before update on manuscript_files begin insert into synthetic_redo_prefix values('prefix'); select raise(fail,'PRIVATE_REDO_FAIL'); end;",
    "select count(*) from synthetic_redo_prefix",
    "select count(*) from manuscript_citation_key_writes",
    "drop trigger test_redo_index_fail",
    "select count(*) from manuscript_citation_key_writes"
  ],
  "file_create": [
    "select count(*) from manuscript_citation_key_writes",
    "select state from writing_note_catalog where manuscript_id=?1 and relative_path='notes/创建.ranote'",
    "create temp trigger test_create_index_fail before insert on manuscript_files begin select raise(fail,'PRIVATE_CREATE_FILE');end;",
    "select count(*) from manuscript_files where manuscript_id=?1",
    "drop trigger test_create_index_fail"
  ],
  "file_save": [
    "select note_id,title,state,search_text,folded_text from writing_note_catalog join writing_note_catalog_body using(manuscript_id,relative_path) where manuscript_id=?1 and relative_path='notes/思路.RANOTE'",
    "select state,error_cause from writing_note_catalog where manuscript_id=?1 and relative_path='second.ranote'",
    "select note_id,state,error_cause from writing_note_catalog where manuscript_id=?1 and relative_path='notes/思路.RANOTE'",
    "select count(*) from writing_note_catalog_body_search where writing_note_catalog_body_search match 'searchrare'",
    "create table synthetic_note_prefix(value text);create temp trigger test_note_body_fail before insert on writing_note_catalog_body begin insert into synthetic_note_prefix values('prefix');select raise(fail,'PRIVATE_NOTE_BODY');end;",
    "select sha256 from manuscript_files where manuscript_id=?1 and relative_path='note.ranote'",
    "select search_text from writing_note_catalog_body where manuscript_id=?1 and relative_path='note.ranote'",
    "select count(*) from synthetic_note_prefix",
    "drop trigger test_note_body_fail",
    "select count(*) from manuscript_citation_key_writes"
  ]
} as const;
export function sql(source: keyof typeof resources, index: number): string {const value: string | undefined = resources[source][index]; if (value === undefined) throw new Error('original SQL identity missing'); return value;}
