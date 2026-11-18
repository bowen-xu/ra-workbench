/** Exact original Core optional-owner recovery test/helper SQL literals. Source bytes only; not executed. */
export const SQL = {
  "fixture": [
    "insert into bibliographic_items\n             (id, item_type, title, created_at, updated_at)\n             values ('stranded-paper', 'journalArticle', 'Stranded paper', 'now', 'now');\n             insert into paper_context_snapshots\n             (id, paper_id, context_hash, context_schema_version, created_at)\n             values ('stranded-snapshot', 'stranded-paper',\n                     'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',\n                     1, 'now');",
    "insert into ai_runs\n             (id, task_kind, status, provider_id, model_id, pipeline_version, prompt_version,\n              output_schema_version, user_goal, scope_hash, input_item_count, max_input_tokens,\n              max_output_tokens, timeout_ms, input_tokens, output_tokens, error_code,\n              error_message, created_at, finished_at, updated_at, context_snapshot_id)\n             values (?3, 'paper_overview', 'failed', 'fixture-generation',\n                     'fixture-v1', 'pipeline', 'prompt', 1, '', ?1, 1, 1000, 1000, 5000,\n                     100, 20, ?2, 'original local failure', 'now', 'now', 'now',\n                     'stranded-snapshot')",
    "insert into ai_run_stages\n             (id, run_id, stage_kind, attempt, status, error_code, error_message,\n              started_at, finished_at, created_at)\n             values ('stranded-stage', ?2, 'validating', 1, 'failed', ?1,\n                     'original stage failure', 'now', 'now', 'now')",
    "insert into ai_evidence_bundles\n             (id, run_id, scope_hash, retrieval_config_version, validation_status, created_at)\n             values ('stranded-bundle', ?2, ?1, 'fixture', 'valid', 'now')",
    "insert into ai_candidates\n             (id, run_id, evidence_bundle_id, candidate_kind, schema_version, current_revision,\n              review_state, validation_status, original_payload_hash, created_at, updated_at)\n             values ('stranded-candidate', ?2, 'stranded-bundle',\n                     'paper_overview_unit_v1', 1, 1, 'unreviewed', 'valid', ?1, 'now', 'now')",
    "insert into ai_candidate_revisions\n             (id, candidate_id, revision, payload_json, payload_hash, editor_kind,\n              source_run_id, parent_revision, change_reason, created_at)\n             values ('stranded-revision', 'stranded-candidate', 1, ?1, ?2, 'ai',\n                     ?3, null, 'provider_generation', 'now')",
    "insert into paper_analysis_workflows\n             (id, paper_id, context_snapshot_id, status, provider_id, model_id,\n              prompt_set_version, revision, created_at, updated_at, completed_at)\n             values ('stranded-workflow', 'stranded-paper', 'stranded-snapshot', 'failed',\n                     'fixture-generation', 'fixture-v1', 'paper-analysis-v1', 1,\n                     'now', 'now', 'now')",
    "insert into paper_analysis_turns\n             (id, workflow_id, ordinal, turn_kind, status, created_at, finished_at)\n             values ('stranded-overview-turn', 'stranded-workflow', 0, 'paper_overview',\n                     'failed', 'now', 'now');\n             insert into paper_analysis_turns\n             (id, workflow_id, ordinal, turn_kind, status, created_at)\n             values ('stranded-concept-turn', 'stranded-workflow', 1, 'paper_concept_map',\n                     'queued', 'now');",
    "insert into paper_analysis_turn_attempts\n             (id, turn_id, attempt, status, normalized_messages_json, provider_id, model_id,\n              error_code, error_message, created_at, started_at, finished_at)\n             values ('stranded-attempt', 'stranded-overview-turn', 1, 'failed', '[]',\n                     'fixture-generation', 'fixture-v1', ?1, 'original workflow failure',\n                     'now', 'now', 'now')",
    "update ai_runs set status='validating',finished_at=null,\n             error_code=case when ?2 then error_code else null end,\n             error_message=case when ?2 then error_message else null end where id=?1",
    "update ai_run_stages set status='running',finished_at=null;\n         update paper_analysis_workflows set status='overview_running',completed_at=null;\n         update paper_analysis_turns set status='running',finished_at=null\n             where id='stranded-overview-turn';\n         update paper_analysis_turn_attempts set status='running',finished_at=null;",
    "update ai_run_stages set error_code=null,error_message=null;",
    "insert into agent_conversations(id,title) values(?1,'optional owner recovery')",
    "insert into agent_submissions(conversation_id,request_id,turn_id,\n             context_snapshot_id,schema_version,input_json) values(?1,?2,?3,?4,1,'{}')",
    "insert into agent_legacy_ai_run_bindings\n             (ai_run_id,conversation_id,request_id,task_kind,candidate_id)\n             values(?1,?2,?3,'paper_overview','stranded-candidate')",
    "select materialized_position from data_runtime_state"
  ],
  "owner": [
    "select status,error_code,error_message,updated_at from ai_runs where id=?1",
    "select materialized_position from data_runtime_state",
    "select (select count(*) from ai_candidates),\n             (select count(*) from ai_candidate_revisions),\n             (select count(*) from ai_candidate_recovery_audits),\n             (select count(*) from paper_analysis_turn_attempts where turn_id='stranded-concept-turn')",
    "select status from paper_analysis_workflows where id='stranded-workflow'",
    "update ai_runs set updated_at='first-missing-owner-startup' where id=?1",
    "select count(*) from hbs_commit_receipts where kind='note' and resource_id=?1 and request_id=?2",
    "select original_run_status,original_run_error_code,original_run_error_message,original_attempt_status,recovery_version from ai_candidate_recovery_audits",
    "update ai_candidates set original_payload_hash=?1 where id='stranded-candidate'",
    "insert into agent_paper_analysis_submissions\n             (attempt_id,conversation_id,request_id,turn_id,context_snapshot_id,paper_id,created_at,candidate_id)\n             select 'stranded-attempt',conversation_id,request_id,turn_id,\n                    'stranded-snapshot','stranded-paper','now','stranded-candidate'\n             from agent_submissions where conversation_id=?1 and turn_id=?2",
    "select r.status,r.error_code,w.status,t.status,a.status,(select count(*) from ai_candidate_recovery_audits) from ai_runs r join paper_analysis_workflows w on w.id='stranded-workflow' join paper_analysis_turns t on t.id='stranded-overview-turn' join paper_analysis_turn_attempts a on a.id='stranded-attempt' where r.id=?1",
    "select terminal_status from agent_paper_analysis_submissions where attempt_id='stranded-attempt'",
    "select count(*) from ai_candidates",
    "select count(*) from paper_analysis_turn_attempts",
    "select status,error_code,(select count(*) from ai_candidate_recovery_audits) from ai_runs where id=?1",
    "create trigger reject_recovery_audit before insert on ai_candidate_recovery_audits begin select raise(abort,'synthetic audit fault'); end;",
    "select r.status,r.error_code,w.status,a.status,(select count(*) from ai_candidate_recovery_audits) from ai_runs r join paper_analysis_workflows w on w.id='stranded-workflow' join paper_analysis_turn_attempts a on a.id='stranded-attempt' where r.id=?1",
    "select count(*) from ai_candidates",
    "drop trigger reject_recovery_audit;"
  ]
} as const;
