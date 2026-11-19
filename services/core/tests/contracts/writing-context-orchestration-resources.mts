/** Original fixed public resources; no private plugin decisions. */
export const extra:Readonly<Record<string,string>>={
  "project-context-current-file.v1.sql": "select sha256 from manuscript_files where manuscript_id=?1 and relative_path=?2 and file_kind in ('tex','bib','style')",
  "project-context-catalog.v1.sql": "select id,title from manuscripts m where status='active' and (instr(lower(title),lower(?1))>0 or exists(select 1 from manuscript_files f where f.manuscript_id=m.id and instr(lower(f.relative_path),lower(?1))>0)) order by updated_at desc,id limit 60",
  "project-context-text-paths.v1.sql": "select relative_path from manuscript_files where manuscript_id=?1 and file_kind in ('tex','bib','style') order by relative_path",
  "project-file-kinds.v1.json": "{\n  \"formatVersion\": 1,\n  \"kinds\": {\n    \"tex\": \"tex\",\n    \"bib\": \"bib\",\n    \"png\": \"image\",\n    \"jpg\": \"image\",\n    \"jpeg\": \"image\",\n    \"pdf\": \"image\",\n    \"eps\": \"image\",\n    \"svg\": \"image\",\n    \"sty\": \"style\",\n    \"cls\": \"style\",\n    \"bst\": \"style\",\n    \"bbx\": \"style\",\n    \"cbx\": \"style\"\n  },\n  \"textKinds\": [\"tex\", \"bib\", \"style\"],\n  \"fallbackKind\": \"other\"\n}\n",
  "project-file-rename.v1.sql": "update manuscript_files set relative_path = ?3,\n             modified_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')\n         where manuscript_id = ?1 and relative_path = ?2\n",
  "project-file-delete.v1.sql": "delete from manuscript_files where manuscript_id = ?1 and relative_path = ?2\n",
  "project-update.v1.sql": "update manuscripts set title = ?2, root_path = ?3,\n             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')\n         where id = ?1\n",
  "project-agent-file-exists.v1.sql": "select exists(select 1 from manuscript_files where manuscript_id=?1 and relative_path=?2)\n",
  "project-agent-file-matches.v1.sql": "select exists(select 1 from manuscript_files where manuscript_id=?1 and relative_path=?2 and sha256=?3 and byte_size=?4)\n",
};
