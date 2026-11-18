// Exact original Rust SQL literal values from history.rs and reconciliation.rs; synthetic fixtures only.
export const HISTORY_SQL=[
  "insert into bibliographic_items(id,item_type,created_at,updated_at)\n                 values('paper','document','now','now')",
  "insert into llm_provider_configs(provider_id,enabled,base_url,timeout_ms,updated_at)\n                 values('legacy-provider',1,'',60000,'now')",
  "insert into paper_ai_reading_sessions(\n                    id,paper_id,attachment_ids_json,parse_run_ids_json,provider_id,model_id,\n                    title,status,created_at,updated_at)\n                 values('legacy-session','paper','[]','[]','legacy-provider','legacy-model',\n                    'Old reading','archived','2026-01-01','2026-01-02')",
  "insert into paper_ai_reading_turns(\n                    id,session_id,ordinal,user_message,assistant_message,messages_json,\n                    provider_id,model_id,status,input_tokens,output_tokens,created_at,finished_at)\n                 values('legacy-turn','legacy-session',0,'What is this?','It is a paper.',\n                    '[{\"role\":\"user\",\"content\":\"What is this?\"},\n                      {\"role\":\"assistant\",\"content\":\"It is a paper.\"}]',\n                    'legacy-provider','legacy-model','succeeded',5,4,'2026-01-01','2026-01-01T01:00:00Z')",
  "insert into paper_ai_reading_turns(\n                    id,session_id,ordinal,user_message,assistant_message,messages_json,\n                    provider_id,model_id,status,input_tokens,output_tokens,created_at,finished_at)\n                 values('legacy-turn-2','legacy-session',1,'Why does it matter?','Because it adds evidence.',\n                    '[{\"role\":\"user\",\"content\":\"Why does it matter?\"},\n                      {\"role\":\"assistant\",\"content\":\"Because it adds evidence.\"}]',\n                    'legacy-provider','legacy-model','succeeded',6,5,\n                    '2026-01-01T02:00:00Z','2026-01-01T03:00:00Z')",
  "select conversation_id,status,expected_event_count\n                 from agent_paper_reading_history_migrations\n                 where paper_id='paper' and legacy_session_id='legacy-session'",
  "select paper_id,legacy_session_id,status,title,bootstrap_kind\n                 from agent_paper_reading_legacy_sessions\n                 where conversation_id=?1",
  "select ordinal,legacy_turn_id,provider_id,model_id,input_tokens,output_tokens\n                     from agent_paper_reading_legacy_turns\n                     where conversation_id=?1 order by ordinal",
  "select count(*) from agent_items where conversation_id=?1",
  "select count(*) from data_sql_operation_receipts where operation_id=?1 and kind='agent.conversation.rename'"
] as const;
export const RECONCILIATION_SQL=[
  "insert into agent_conversations(id,title,durable_count) values(?1,'Legacy',1)",
  "insert into agent_items(conversation_id,ordinal,schema_version,payload_json) values(?1,0,1,?2)",
  "update agent_items set payload_json=?1 where conversation_id=?2",
  "insert into bibliographic_items(id,item_type,created_at,updated_at)\n                 values('paper','document','now','now')",
  "insert into llm_provider_configs(provider_id,enabled,base_url,timeout_ms,updated_at)\n                 values('legacy-provider',1,'',60000,'now')",
  "insert into paper_ai_reading_sessions(\n                    id,paper_id,attachment_ids_json,parse_run_ids_json,provider_id,model_id,\n                    title,status,created_at,updated_at)\n                 values('legacy-active','paper','[]','[]','legacy-provider','legacy-model',\n                    'Active reading','active','2026-01-01','2026-01-02')",
  "insert into paper_ai_reading_turns(\n                    id,session_id,ordinal,user_message,assistant_message,messages_json,\n                    provider_id,model_id,status,created_at)\n                 values('legacy-running-turn','legacy-active',0,'Continue this paper','',\n                    '[{\"role\":\"user\",\"content\":\"Continue this paper\"}]',\n                    'legacy-provider','legacy-model','running','2026-01-01')",
  "update paper_ai_reading_turns set status='succeeded', assistant_message='Done',\n                 finished_at='2026-01-01T01:00:00Z' where id='legacy-running-turn'",
  "select count(*) from agent_paper_reading_history_migrations",
  "select count(*) from agent_conversations"
] as const;
