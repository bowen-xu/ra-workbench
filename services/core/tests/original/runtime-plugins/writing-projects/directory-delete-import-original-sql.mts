/** Exact original directories/file_changes/project_deletion/resource_import SQL literal bytes, including raw strings. */
const resources = {
  "directories": [
    "insert into writing_sessions(manuscript_id,open_paths_json,active_path,cursor_state_json,layout_state_json,updated_at) values(?1,?2,?3,?4,'{\"preview\":false}','old')",
    "insert into manuscript_recovery_drafts values(?1,?2,?3,'unsaved','old')",
    "update manuscripts set root_path='chapters/main.tex' where id=?1",
    "select open_paths_json,active_path,cursor_state_json,layout_state_json from writing_sessions where manuscript_id=?1",
    "select relative_path from manuscript_recovery_drafts order by relative_path",
    "select note_id,relative_path from writing_note_catalog where manuscript_id=?1",
    "select count(*) from writing_note_catalog_body_search where writing_note_catalog_body_search match 'folderrare'",
    "update manuscripts set root_path='managed/root.tex' where id=?1",
    "update manuscripts set root_path='main.tex' where id=?1",
    "select open_paths_json,active_path,cursor_state_json from writing_sessions where manuscript_id=?1",
    "select count(*) from manuscript_recovery_drafts where relative_path='notes-old/keep.tex'",
    "select count(*) from manuscript_files where relative_path='notes/a.tex'",
    "create table synthetic_directory_prefix(value text); create temp trigger test_directory_fail before update on manuscript_files begin insert into synthetic_directory_prefix values('prefix'); select raise(fail,'PRIVATE_DIRECTORY_FAILURE');end;",
    "select count(*) from synthetic_directory_prefix",
    "drop trigger test_directory_fail",
    "create temp trigger test_directory_delete_fail before delete on manuscript_files begin select raise(fail,'PRIVATE_DELETE_FAILURE');end;",
    "drop trigger test_directory_delete_fail",
    "create temp trigger test_directory_rollback before delete on manuscript_files begin select raise(rollback,'PRIVATE_ROLLBACK');end;",
    "select count(*) from manuscript_files where relative_path='chapters/a.tex'"
  ],
  "changes": [
    "select count(*) from manuscript_citation_key_writes",
    "select note_id,title,state,search_text from writing_note_catalog join writing_note_catalog_body using(manuscript_id,relative_path) where manuscript_id=?1 and relative_path='notes/Renamed.RANOTE'",
    "select root_path from manuscripts where id=?1",
    "select relative_path from manuscript_files where manuscript_id=?1",
    "select count(*) from writing_note_catalog where manuscript_id=?1",
    "select count(*) from writing_note_catalog_body_search where writing_note_catalog_body_search match 'stable'",
    "create table synthetic_change_prefix(value text);create temp trigger test_file_rename_fail before update on manuscript_files begin insert into synthetic_change_prefix values('rename');select raise(fail,'PRIVATE_RENAME_FAILURE');end;",
    "drop trigger test_file_rename_fail;create temp trigger test_file_delete_fail before delete on manuscript_files begin insert into synthetic_change_prefix values('delete');select raise(fail,'PRIVATE_DELETE_FAILURE');end;",
    "select count(*) from synthetic_change_prefix",
    "select count(*) from manuscript_files where manuscript_id=?1"
  ],
  "deletion": [
    "update manuscripts set status='archived' where id=?1",
    "insert into manuscript_compile_runs(id,manuscript_id,engine,root_path,status,created_at) values('persisted-run',?1,'pdflatex','main.tex','queued','now')",
    "insert into writing_sessions values(?1,'[\"main.tex\"]','main.tex','{}','{}','now')",
    "insert into manuscript_recovery_drafts values(?1,'main.tex',?2,'unsaved','now')",
    "select count(*) from {table} where {field}=?1",
    "create table synthetic_project_delete_prefix(value text);create temp trigger test_project_delete_fail before delete on manuscripts begin insert into synthetic_project_delete_prefix values('prefix');select raise(fail,'PRIVATE_DELETE_FAILURE');end;",
    "select status from manuscripts where id=?1",
    "select count(*) from synthetic_project_delete_prefix",
    "drop trigger test_project_delete_fail"
  ],
  "imports": [
    "select count(*) from manuscript_bibliography_entries",
    "select original_content from manuscript_bibliography_files where manuscript_id=?1 and relative_path='assets/refs.bib'",
    "select count(*) from manuscript_bibliography_entries",
    "create trigger fail_resource_registration before insert on manuscript_files when new.relative_path='assets/figure.png' begin select raise(abort,'synthetic resource registration'); end;",
    "drop trigger fail_resource_registration",
    "create trigger fail_resource_projection before update of content_hash on manuscript_bibliography_files when new.relative_path='assets/refs.bib' begin select raise(abort,'synthetic projection failure'); end;",
    "select id,original_bibtex from manuscript_bibliography_entries where manuscript_id=?1",
    "select original_content from manuscript_bibliography_files where manuscript_id=?1 and relative_path='assets/refs.bib'",
    "drop trigger fail_resource_projection"
  ]
} as const;
export function sql(source: keyof typeof resources, index: number): string {const value: string | undefined = resources[source][index]; if (value === undefined) throw new Error('original SQL identity missing'); return value;}
