/** Original writing_projects fixture/creation/publication SQL literals, byte preserved. */
const resources = {
  "base": [
    "insert into research_projects(id,title,summary,created_at) values('synthetic','Synthetic','','now')",
    "insert into manuscripts(id,project_id,title,root_path,status,created_at,updated_at) values(?1,'synthetic',?2,'main.tex',?3,'created','updated')"
  ],
  "creation": [
    "select count(*) from manuscripts where id=?1",
    "select relative_path,file_kind,byte_size,sha256 from manuscript_files where manuscript_id=?1",
    "select count(*) from research_projects where id=?1",
    "create temp trigger test_writing_default_abort before insert on research_projects when new.id='__standalone_writing__' begin select raise(abort,'PRIVATE_DEFAULT_FAILURE');end;",
    "select count(*) from manuscripts where id=?1",
    "create temp trigger test_writing_index_abort before insert on manuscript_files begin select raise(abort,'PRIVATE_INDEX_FAILURE');end;",
    "drop trigger test_writing_index_abort;\n        create table synthetic_deferred_writing_failure(project_id text references research_projects(id) deferrable initially deferred);\n        create temp trigger test_writing_commit_abort after insert on manuscripts begin insert into synthetic_deferred_writing_failure values('missing');end;",
    "select count(*) from synthetic_deferred_writing_failure"
  ],
  "publication": [
    "insert into research_projects(id,title,summary,created_at) values('synthetic','Synthetic','','now')",
    "insert into manuscripts(id,project_id,title,root_path,status,created_at,updated_at) values(?1,'synthetic','Synthetic','main.tex','active','now','now')",
    "insert into manuscript_files(manuscript_id,relative_path,file_kind,byte_size,sha256,modified_at) values(?1,'note.ranote','other',0,?2,'now')",
    "delete from writing_note_catalog where manuscript_id=?1",
    "select state from writing_note_catalog"
  ]
} as const;
export function sql(source: keyof typeof resources, index: number): string {const value: string | undefined = resources[source][index]; if (value === undefined) throw new Error('original SQL identity missing'); return value;}
export const EXPECTED_CREATED_TEMPLATE = "\\documentclass{article}\n\\usepackage[utf8]{inputenc}\n\\title{A 研究}\n\\begin{document}\n\\maketitle\n\n\\bibliographystyle{plain}\n\\bibliography{references}\n\\end{document}\n";
