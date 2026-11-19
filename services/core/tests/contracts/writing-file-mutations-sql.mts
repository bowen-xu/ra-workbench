/** Original public Core-approved mutation SQL resources; byte preserving. */
export const statements:Readonly<Record<string,string>>={
  "project-file-rename.v1.sql": "update manuscript_files set relative_path = ?3,\n             modified_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')\n         where manuscript_id = ?1 and relative_path = ?2\n",
  "project-file-delete.v1.sql": "delete from manuscript_files where manuscript_id = ?1 and relative_path = ?2\n",
  "project-active-compile.v1.sql": "select exists(select 1 from manuscript_compile_runs where manuscript_id = ?1 and status in ('queued', 'running'))\n",
  "project-delete.v1.sql": "delete from manuscripts where id = ?1\n",
  "project-note-source-hash.v1.sql": "select source_hash from writing_note_catalog where manuscript_id=?1 and relative_path=?2\n",
  "project-note-ready.v1.sql": "update writing_note_catalog set note_id=?3,state='ready',error_cause=null where manuscript_id=?1 and relative_path=?2 and (note_id is not ?3 or state<>'ready' or error_cause is not null)\n",
  "project-note-body-upsert.v1.sql": "insert into writing_note_catalog_body(manuscript_id,relative_path,search_text,folded_text)values(?1,?2,?3,?4) on conflict(manuscript_id,relative_path) do update set search_text=excluded.search_text,folded_text=excluded.folded_text where search_text is not excluded.search_text or folded_text is not excluded.folded_text\n",
  "project-note-error.v1.sql": "update writing_note_catalog set note_id=null,state='error',error_cause=?3 where manuscript_id=?1 and relative_path=?2\n",
  "project-note-body-delete.v1.sql": "delete from writing_note_catalog_body where manuscript_id=?1 and relative_path=?2\n",
  "project-update.v1.sql": "update manuscripts set title = ?2, root_path = ?3,\n             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')\n         where id = ?1\n"
};
