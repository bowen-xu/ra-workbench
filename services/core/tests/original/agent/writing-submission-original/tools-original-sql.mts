/** Exact original test-only SQL resources for compile/Git/input queue cases. */
const resources = {
  "child": [],
  "compile": [
    "drop table manuscript_compile_runs",
    "insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values (?1,'manuscript',?2)",
    "insert into manuscript_compile_runs(id,manuscript_id,engine,root_path,status,created_at) values(?1,?2,'pdflatex','main.tex',?3,'same-time')",
    "insert into manuscript_compile_artifacts(id,run_id,artifact_kind,cache_relative_path,byte_size) values(?1,?2,'pdf','synthetic.pdf',9)"
  ],
  "workspace": [],
  "git": [
    "update manuscripts set status='archived' where id=?1",
    "delete from agent_conversation_bindings where conversation_id=?1"
  ],
  "patch": [],
  "queue": [
    "delete from agent_conversation_bindings where conversation_id=?1",
    "select count(*) from agent_submissions"
  ]
} as const;
export function sql(source: keyof typeof resources, index: number): string {const value = resources[source][index]; if (value === undefined) throw new RangeError(`Original tools SQL ${source}:${index}`); return value;}
