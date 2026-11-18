/** Exact original instructions / shared shell / runtime / discard SQL bytes. */
const resources = {
  "instructions": [
    "insert into manuscript_files(manuscript_id,relative_path,file_kind,byte_size,sha256,modified_at) values (?1,'sections/section.tex','tex',?2,?3,'now')",
    "select count(*) from agent_submissions where request_id=?1",
    "select count(*) from data_sql_operation_receipts where operation_id=?1"
  ],
  "overrides": [],
  "mcp": [],
  "synctex": [
    "insert into agent_items(conversation_id,ordinal,schema_version,payload_json) values(?1,0,1,?2)"
  ],
  "textPatch": [],
  "shell": [
    "select count(*) from agent_text_read_scopes"
  ],
  "denial": [
    "select count(*) from agent_text_patch_calls where conversation_id=?1 and request_id=?2",
    "select manifest_hash,manifest_json from agent_execution_workspaces where conversation_id=?1 and request_id=?2",
    "update agent_execution_workspaces set manifest_hash=?3,manifest_json=?4 where conversation_id=?1 and request_id=?2",
    "update agent_execution_workspaces set manifest_hash=?3,manifest_json=?4 where conversation_id=?1 and request_id=?2"
  ],
  "retention": [],
  "legacy": [
    "update agent_text_tool_contracts set version=1 where conversation_id=?1 and request_id=?2"
  ],
  "outer": [],
  "query": [
    "alter table agent_text_patch_calls rename to held_patch_calls;\n        create temp table patch_lookup_fault(request_id text primary key);\n        create temp view agent_text_patch_calls as select p.conversation_id,p.request_id,p.input_sha256,p.state,\n        case when exists(select 1 from patch_lookup_fault f where f.request_id=p.request_id)\n             then json('private synthetic malformed json') else p.results_json end as results_json\n        from main.held_patch_calls p;\n        create temp trigger patch_lookup_update instead of update on agent_text_patch_calls\n        begin update held_patch_calls set input_sha256=new.input_sha256,state=new.state,results_json=new.results_json\n              where conversation_id=old.conversation_id and request_id=old.request_id;end;",
    "insert into patch_lookup_fault(request_id) values(?1)",
    "drop trigger patch_lookup_update;drop view agent_text_patch_calls;drop table patch_lookup_fault;alter table held_patch_calls rename to agent_text_patch_calls;"
  ],
  "targets": [],
  "zeroRows": [],
  "compileRuntime": [
    "update manuscript_files set sha256=?1,byte_size=?2 where manuscript_id=?3 and relative_path='main.tex'",
    "select status from manuscript_compile_runs where id=?1",
    "delete from agent_conversation_bindings where conversation_id=?1"
  ],
  "workspaceRuntime": [],
  "discard": [
    "update agent_conversations set archived=1",
    "delete from agent_conversation_bindings",
    "create trigger fail_release before delete on agent_execution_workspaces begin select raise(abort,'fixture'); end;",
    "drop trigger fail_release;"
  ],
  "journal": [
    "select exists(select 1 from sqlite_schema where type='table' and name='held_patch_calls')",
    "select state,results_json from main.held_patch_calls where conversation_id=?1 and request_id=?2",
    "select state,results_json from main.agent_text_patch_calls where conversation_id=?1 and request_id=?2",
    "create temp table patch_journal_fault(request_id text primary key,point text not null);\n        create temp trigger patch_journal_insert_fault before insert on main.agent_text_patch_calls\n        when exists(select 1 from patch_journal_fault f where f.request_id=new.request_id and f.point='insert')\n        begin select raise(abort,'private synthetic journal cause'); end;\n        create temp trigger patch_journal_update_fault before update on main.agent_text_patch_calls\n        when exists(select 1 from patch_journal_fault f where f.request_id=old.request_id and (f.point='update' or (f.point='terminal' and new.state='complete')))\n        begin select raise(abort,'private synthetic journal cause'); end;\n        create temp trigger patch_journal_update_ignore before update on main.agent_text_patch_calls\n        when exists(select 1 from patch_journal_fault f where f.request_id=old.request_id and f.point='ignore-terminal' and new.state='complete')\n        begin select raise(ignore); end;\n        create temp trigger patch_journal_insert_ignore before insert on main.agent_text_patch_calls\n        when exists(select 1 from patch_journal_fault f where f.request_id=new.request_id and f.point='ignore-insert')\n        begin select raise(ignore); end;",
    "insert into patch_journal_fault(request_id,point) values(?1,?2)",
    "drop trigger patch_journal_insert_fault;drop trigger patch_journal_update_fault;drop trigger patch_journal_update_ignore;drop trigger patch_journal_insert_ignore;drop table patch_journal_fault;"
  ]
} as const;
export function sql(source: keyof typeof resources, index: number): string {const value = resources[source][index]; if (value === undefined) throw new RangeError(`Original instructions/shell SQL ${source}:${index}`); return value;}
