// Original workspace submission production SQL literal bytes, Workbench c54f796. One entry differs: `root.rs:check_binding` joins no table of the domain. Whether a resource may still host a session is its package's answer (`scope.mts`), taken before the connection.
export const WORKSPACE_SUBMISSION_SQL={
  "root.rs:check_binding": [
    "select exists(select 1 from agent_conversation_bindings b join agent_conversations c on c.id=b.conversation_id where b.conversation_id=?1 and b.resource_kind not in ('note','readingNote') and b.resource_id=?2 and c.archived=0)"
  ],
  "compaction.rs:read_in": [
    "select exists(select 1 from sqlite_schema where type='table' and name='agent_compaction_preparations')",
    "select coalesce(max(version),0) from schema_migrations",
    "select expected_revision from agent_compaction_preparations where conversation_id=?1 and request_id=?2"
  ],
  "compaction.rs:check_prepare_in": [
    "select durable_count from agent_conversations where id=?1"
  ],
  "compaction.rs:freeze_in": [
    "insert into agent_compaction_preparations(conversation_id,request_id,expected_revision) values(?1,?2,?3)"
  ],
  "execution.rs:run_prepared": [
    "select exists(select 1 from agent_submission_images where conversation_id=?1 and request_id=?2)"
  ],
  "execution.rs:validate_start_for_queue": [
    "select exists(select 1 from agent_queue_submission_origins where conversation_id=?1 and request_id=?2)"
  ],
  "steering.rs:check_scope": [
    "select request_id from agent_submissions where conversation_id=?1 and turn_id=?2"
  ],
  "tools/compile_workspace.rs:detect_toolchain": [
    "select strftime('%Y-%m-%dT%H:%M:%fZ', 'now')"
  ],
  "workspace/application_rollback_check.rs:check_with_source": [
    "select relative_path from content_objects where sha256=?1"
  ],
  "workspace/apply_editor.rs:replacement_text": [
    "select relative_path from content_objects where sha256=?1"
  ],
  "workspace/disk_mutation.rs:prepare_in_root": [
    "select relative_path from content_objects where sha256=?1"
  ],
  "workspace/frozen_review.rs:review_proposal_file": [
    "select relative_path from content_objects where sha256=?1"
  ],
  "workspace/preflight.rs:verify_snapshot": [
    "select relative_path from content_objects where sha256=?1"
  ],
  "workspace/successor_preparation.rs:prepare": [
    "select exists(select 1 from agent_workspace_generations where conversation_id=?1 and request_id=?2 and (generation=?3 or lease_id=?4))"
  ],
  "workspace/undo_preview.rs:preview_with_capture": [
    "select relative_path from content_objects where sha256=?1"
  ],
  "workspace/undo_resume.rs:preflight_with_capture": [
    "select relative_path from content_objects where sha256=?1"
  ],
  "workspace/undo_rollback_plan.rs:check_with_source": [
    "select relative_path from content_objects where sha256=?1"
  ]
} as const;
