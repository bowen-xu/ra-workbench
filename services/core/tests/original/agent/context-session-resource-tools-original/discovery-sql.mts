// Exact original discovery.rs synthetic SQL literals.
export const SQL=[
  "update note_pages set title=?1 where id=?2",
  "update note_pages set title='Methods.md' where id=?1",
  "update note_pages set title='Results.md' where id=?1",
  "update note_pages set status='trashed' where id=?1",
  "update note_pages set title=?1 where id=?2",
  "insert into research_projects(id,title,summary,created_at) values ('project','Fixture','','now')",
  "insert into manuscripts(id,project_id,title,root_path,created_at,updated_at) values (?1,'project','Fixture','main.tex','now','now')",
  "insert into manuscript_files(manuscript_id,relative_path,file_kind,byte_size,sha256,modified_at) values (?1,?2,'tex',1,?3,'now')"
] as const;
