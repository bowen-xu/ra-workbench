/** Exact original disk undo/detached-source test SQL bytes. */
const resources = {
  "cancel": [
    "create trigger fail_undo_ack before update of status on agent_change_sets when new.status='undone' begin select raise(abort,'fixture'); end;"
  ],
  "commands": [],
  "discovery": [
    "vacuum into ?1",
    "update agent_conversations set archived=1 where id=?1",
    "update agent_conversations set archived=0 where id=?1",
    "delete from agent_conversation_bindings where conversation_id=?1",
    "insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values (?1,'manuscript',?2)",
    "drop trigger agent_proposal_undo_sources_immutable",
    "update agent_proposal_undo_sources set source_json='{}' where operation_id=?1"
  ],
  "execution": [
    "select count(*) from manuscript_files where manuscript_id=?1 and relative_path=?2",
    "create trigger fail_undo_finish before update of status on agent_change_sets when new.status='undone' begin select raise(abort,'fixture'); end;",
    "drop trigger fail_undo_finish",
    "select sha256 from manuscript_files where manuscript_id=?1 and relative_path='main.tex'"
  ],
  "file_ownership": [
    "update agent_conversations set archived=1 where id=?1",
    "delete from agent_conversation_bindings where conversation_id=?1",
    "update manuscripts set status='archived' where id=?1"
  ],
  "preparation": [
    "update agent_proposal_undo_sources set source_json=null where operation_id=?1",
    "delete from agent_proposal_undos where operation_id=?1",
    "vacuum into ?1",
    "create trigger deny_undo_source before insert on agent_proposal_undo_sources begin select raise(abort,'fixture'); end;",
    "select count(*) from agent_proposal_applications",
    "drop trigger deny_undo_source"
  ],
  "preview": [],
  "progress": [],
  "resume": [
    "select relative_path from content_objects where sha256=?1"
  ],
  "rollback": [
    "create trigger fail_undo_restore before update of phase on agent_proposal_application_files when new.phase='restored' begin select raise(abort,'fixture'); end;",
    "drop trigger fail_undo_restore;"
  ],
  "rollback_plan": [
    "create trigger fail_finish_undo before update of status on agent_proposal_applications when new.direction='undo' and new.status='applied' begin select raise(abort,'fixture'); end;",
    "drop trigger fail_finish_undo; create trigger fail_restore_main before update of phase on agent_proposal_application_files when new.relative_path='main.tex' and new.phase='restored' begin select raise(abort,'fixture'); end;",
    "drop trigger fail_restore_main;"
  ],
  "deleted_chat": [
    "update agent_conversations set archived=1 where id=?1",
    "select title,durable_count from agent_conversations where id=?1",
    "select count(*) from {table}",
    "update agent_conversations set archived=1 where id=?1",
    "update agent_change_sets set baseline_json='{}' where id=?1",
    "drop trigger agent_change_set_baseline_immutable",
    "update agent_change_sets set baseline_json='{}' where id=?1",
    "update agent_conversations set archived=1 where id=?1",
    "vacuum into ?1",
    "pragma foreign_keys=on"
  ],
  "discarded_workspace": []
} as const;
export function sql(source: keyof typeof resources, index: number): string {const value = resources[source][index]; if (value === undefined) throw new RangeError(`Original publication undo SQL ${source}:${index}`); return value;}
