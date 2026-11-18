/** Exact archived Writing submission test/fixture SQL bytes. */
const resources = {
  "submission": [
    "select count(*) from agent_items",
    "select count(*) from agent_items",
    "insert into note_pages(id,title,created_at,updated_at) values (?1,'Saved supplementary note','now','now')",
    "update note_pages set title='Changed later',revision=revision+1 where id=?1",
    "insert into research_projects(id,title,summary,created_at) values ('project','fixture','','now')",
    "insert into manuscripts(id,project_id,title,root_path,created_at,updated_at) values (?1,'project','fixture','main.tex','now','now')",
    "insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values (?1,'manuscript',?2)",
    "insert into llm_provider_configs(provider_id,enabled,base_url,timeout_ms,updated_at) values ('deepseek',1,'',60000,'now') on conflict(provider_id) do update set enabled=1,base_url=''",
    "insert into llm_model_routes(route_kind,route_id,model_kind,provider_id,model_id,updated_at) values ('default','text','text','deepseek','fixture-model','now') on conflict(route_kind,route_id) do update set provider_id='deepseek',model_id='fixture-model'",
    "insert into manuscript_files(manuscript_id,relative_path,file_kind,byte_size,sha256,modified_at) values (?1,'main.tex','tex',17,?2,'now')",
    "select count(*) from agent_submissions",
    "update llm_model_routes set model_id='changed-default'",
    "update agent_submissions set input_json=json_set(input_json,'$.context[0].anchor',?1)",
    "delete from agent_conversation_bindings"
  ],
  "contract": [
    "select count(*) from agent_items",
    "insert into concept_retrieval_traces\n             (id, paper_id, query_sha256, status, config_json, context_text, context_sha256,\n              seed_count, edge_count, source_count, external_paper_count, created_at, expires_at)\n             values (?1, null, ?2, 'previewed', '{}', ?3, ?4, 0, 0, 0, 0,\n                     strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),\n                     strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+15 minutes'))",
    "select status from concept_retrieval_traces where id=?1",
    "insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values (?1,'manuscript',?2)",
    "update agent_conversations set archived=1",
    "select count(*) from data_sql_operation_receipts",
    "update agent_conversations set archived=1",
    "select count(*) from data_sql_operation_receipts",
    "create trigger fail_submission before insert on agent_submissions begin select raise(abort,'fixture'); end;",
    "select count(*) from data_sql_operation_receipts"
  ],
  "retention": [
    "alter table llm_provider_configs rename to synthetic_model_providers;\n            create view llm_provider_configs as select provider_id,pause_native_model_settings(enabled) as enabled,base_url,timeout_ms,updated_at from synthetic_model_providers;",
    "select count(*) from agent_submissions where request_id=?1",
    "select count(*) from data_sql_operation_receipts where operation_id=?1",
    "select count(*) from agent_items"
  ],
  "owned": [
    "insert into concept_retrieval_traces\n        (id,paper_id,query_sha256,status,config_json,context_text,context_sha256,\n         seed_count,edge_count,source_count,external_paper_count,created_at,expires_at)\n        values(?1,null,?2,'previewed','{}',?3,?4,0,0,0,0,\n        strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now','+15 minutes'))",
    "select status from concept_retrieval_traces where id=?1",
    "select count(*) from agent_items where conversation_id=?1",
    "update llm_provider_configs set enabled=0 where provider_id='deepseek'",
    "select max(version) from schema_migrations",
    "select exists(select 1 from sqlite_schema where name='data_sql_operation_receipts')",
    "insert into note_pages(id,title,created_at,updated_at) values(?1,'Synthetic supplemental note','now','now')",
    "delete from data_sql_operation_receipts where operation_id=?1",
    "alter table data_runtime_state rename to synthetic_unavailable_prepare_state"
  ],
  "dynamic": [
    "insert into manuscript_files(manuscript_id,relative_path,file_kind,byte_size,sha256,modified_at) values (?1,'new.tex','tex',?2,?3,'now')"
  ]
} as const;
export function sql(source: keyof typeof resources, index: number): string {const value = resources[source][index]; if (value === undefined) throw new RangeError(`Original Writing SQL ${source}:${index}`); return value;}
