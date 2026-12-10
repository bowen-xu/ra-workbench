/** Retained shared workspace fixture SQL literal bytes. */
const resources = {
  "workspace_fixture": [
    "insert into research_projects(id,title,summary,created_at) values ('project','fixture','','now')",
    "insert into manuscripts(id,project_id,title,root_path,created_at,updated_at) values (?1,'project','fixture','main.tex','now','now')",
    "insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values (?1,'manuscript',?2)",
    "insert into llm_provider_configs(provider_id,enabled,base_url,timeout_ms,updated_at) values ('deepseek',1,'',60000,'now') on conflict(provider_id) do update set enabled=1,base_url=''",
    "insert into llm_model_routes(route_kind,route_id,model_kind,provider_id,model_id,updated_at) values ('default','text','text','deepseek','fixture-model','now') on conflict(route_kind,route_id) do update set provider_id='deepseek',model_id='fixture-model'",
    "insert into manuscript_files(manuscript_id,relative_path,file_kind,byte_size,sha256,modified_at) values (?1,'main.tex','tex',17,?2,'now')"
  ]
} as const;
export function sql(source: keyof typeof resources, index: number): string {const value: string | undefined = resources[source][index]; if (value === undefined) throw new Error('original SQL identity missing'); return value;}
