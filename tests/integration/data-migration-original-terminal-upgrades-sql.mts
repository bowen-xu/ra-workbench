// Exact SQL literals from original terminal upgrade tests, Workbench c54f796.
export const SQL: Readonly<Record<string, readonly string[]>> = {
  "versions:a_pause_update_trigger_failure_rolls_back_queue_history_and_original_batch_receipt": [
    "create trigger reject_terminal_queue_update after update on agent_input_queues begin select raise(abort,'synthetic pause rejection'); end;",
    "drop trigger reject_terminal_queue_update;"
  ],
  "versions:failed_215_registration_restores_deployed_trigger_checksum_and_queue_before_reopen": [
    "create trigger reject_215 before insert on schema_migrations when new.version=215 begin select raise(abort,'synthetic migration rejection'); end;",
    "select count(*) from migration_checksums where version=215",
    "drop trigger reject_215;"
  ],
  "versions:completed_terminal_leaves_queue_unchanged_and_absent_queue_retains_original_pause_default": [],
  "versions:unsupported_or_bad_headers_and_unpaused_revision_overflow_abort_the_entire_terminal": [],
  "versions:original_213_rejects_v3_v4_terminals_then_215_commits_the_same_original_batch": [],
  "versions:real_213_upgrade_preserves_v1_to_v4_payloads_origins_holds_and_claims_after_reopen": [
    "select count(*) from pragma_foreign_key_check"
  ],
  "versions:unchanged_history": [
    "select durable_count from agent_conversations where id=?1",
    "select count(*) from agent_journal_records where conversation_id=?1",
    "select count(*) from agent_journal_batches where conversation_id=?1",
    "select count(*) from data_journal_operation_ids where conversation_id=?1"
  ],
  "versions:trigger": [
    "select sql from sqlite_schema where name='agent_terminal_queue_pause'"
  ],
  "versions:checksums": [
    "select version,sha256 from migration_checksums where version<=213 order by version"
  ],
  "versions:append": [],
  "versions:terminal": [],
  "versions:row": [
    "select revision,snapshot_json from agent_input_queues where conversation_id=?1"
  ],
  "versions:insert_queue": [
    "insert into agent_input_queues(conversation_id,revision,snapshot_json) values(?1,?2,?3)"
  ],
  "versions:snapshot": [],
  "versions:conversation": [
    "insert into agent_conversations(id,title) values(?1,'Synthetic terminal queue')"
  ],
  "versions:latest_registered": [],
  "versions:latest": [
    "select max(version) from schema_migrations"
  ],
  "startup:older_212_v4_pending_terminal_is_not_misrepresented_as_supported_by_the_213_edge": [],
  "startup:altered_deployed_trigger_fails_before_compatibility_ddl_or_replay": [
    "drop trigger agent_terminal_queue_pause; create trigger agent_terminal_queue_pause after insert on agent_journal_records begin select 1; end;"
  ],
  "startup:committed_215_with_replay_failure_recovers_on_reopen_without_repeating_ddl": [
    "create trigger reject_terminal before insert on agent_journal_records when json_extract(new.payload_json,'$.payload.type')='turnFinished' begin select raise(abort,'synthetic replay failure after 215'); end;",
    "drop trigger reject_terminal; create trigger reject_repeated_215 before insert on schema_migrations when new.version=215 begin select raise(abort,'repeated 215'); end;"
  ],
  "startup:failed_215_registration_leaves_old_trigger_and_the_exact_pending_suffix": [
    "create trigger reject_215 before insert on schema_migrations when new.version=215 begin select raise(abort,'synthetic 215 registration failure'); end;",
    "select sql from sqlite_schema where type='trigger' and name=?1",
    "drop trigger reject_215;"
  ],
  "startup:actual_213_pending_terminal_v3_v4_replays_through_registered_215_and_reopens": [
    "select materialized_position from data_runtime_state"
  ],
  "startup:deployed_215_pending_log_replays_before_216_backfill_and_survives_reopen": [
    "insert into bibliographic_items(id,item_type,created_at,updated_at) values('synthetic-paper','document','now','now')",
    "insert into agent_paper_reading_history_migrations(paper_id,legacy_session_id,conversation_id,expected_event_count,status) values('synthetic-paper','legacy',?1,100,'pending')",
    "delete from bibliographic_items where id='synthetic-paper'",
    "select count(*) from agent_legacy_import_recovery_guards where conversation_id=?1",
    "select count(*) from agent_legacy_import_recovery_guards where conversation_id=?1"
  ],
  "startup:deployed_216_pending_log_replays_through_217_without_fabricated_intent": [
    "insert into bibliographic_items(id,item_type,created_at,updated_at) values('synthetic-paper','document','now','now')",
    "insert into agent_paper_reading_history_migrations(paper_id,legacy_session_id,conversation_id,expected_event_count,status) values('synthetic-paper','legacy',?1,100,'pending')",
    "select (select event_intent_required from agent_paper_reading_history_migrations where conversation_id=?1),\n                    (select count(*) from agent_legacy_event_intents where conversation_id=?1),\n                    (select count(*) from agent_legacy_import_recovery_guards where conversation_id=?1)"
  ],
  "startup:failed_interleaving_version_fence_keeps_replayed_suffix_for_retry": [
    "create trigger reject_interleaving_version before insert on schema_migrations when new.version=218 begin select raise(abort,'synthetic failure'); end;",
    "select materialized_position from data_runtime_state",
    "drop trigger reject_interleaving_version;"
  ],
  "startup:deployed_217_pending_log_replays_before_interleaving_version_fence": [],
  "startup:deployed_219_paired_log_upgrades_and_reopens_with_pending_history": [],
  "startup:fixture": [
    "select epoch from data_runtime_state"
  ],
  "startup:preserved": [
    "select json_array(conversation_id,request_id,turn_id,context_snapshot_id,input_json) from agent_submissions order by request_id",
    "select json_array(input_id,conversation_id,request_id,expected_revision,result_json) from agent_input_queue_previews order by input_id",
    "select json_array(conversation_id,request_id,input_id) from agent_queue_submission_origins order by request_id",
    "select json_array(request_id,conversation_id,command_json,result_json) from agent_input_queue_receipts order by request_id",
    "select json_array(operation_id,epoch,kind,version,hex(fingerprint),sql_fence_position,result_json) from data_sql_operation_receipts order by operation_id"
  ],
  "startup:checksums": [
    "select version,sha256 from migration_checksums where version<=?1 order by version"
  ],
  "startup:queue": [
    "select snapshot_json from agent_input_queues where conversation_id=?1"
  ],
  "startup:latest": [
    "select max(version) from schema_migrations"
  ],
  "startup:assert_recovered": [
    "select materialized_position from data_runtime_state",
    "select epoch,position,result_json from data_operation_receipts where operation_id=?1",
    "select count(*) from schema_migrations where version=215"
  ],
  "startup:assert_pending": [
    "select materialized_position from data_runtime_state",
    "select durable_count from agent_conversations where id=?1"
  ],
  "startup:factory": [],
  "startup:sql": [],
  "startup:log_path": [],
  "startup:sql_path": []
};
export function sql(owner: string, index: number): string {const value = SQL[owner]?.[index]; if (value === undefined) throw new Error(`missing original terminal SQL ${owner}/${index}`); return value;}
