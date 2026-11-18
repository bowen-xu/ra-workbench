/** Exact original editor/undo/checkpoint/current-target test SQL bytes. */
const resources = {
  "editor": [
    "update agent_conversations set archived=1 where id=?1",
    "delete from agent_conversation_bindings where conversation_id=?1",
    "create trigger fail_editor_ack before update of phase on agent_proposal_application_files when new.phase='acknowledged' begin select raise(abort,'fixture'); end;",
    "drop trigger fail_editor_ack;",
    "select sha256 from manuscript_files where relative_path='main.tex'"
  ],
  "flow": [
    "create trigger deny_undo_finish before update of status on agent_change_sets when new.status='undone' begin select raise(abort,'fixture'); end;",
    "drop trigger deny_undo_finish",
    "select status from agent_change_sets where id=?1"
  ],
  "resume": [],
  "restoration": [
    "update agent_conversations set archived=1 where id=?1",
    "delete from agent_conversation_bindings where conversation_id=?1",
    "create trigger fail_undo_restore_ack before update of phase on agent_proposal_application_files when new.phase='restored' begin select raise(abort,'fixture'); end;",
    "drop trigger fail_undo_restore_ack;"
  ],
  "rebind": [
    "insert into manuscript_files(manuscript_id,relative_path,file_kind,byte_size,sha256,modified_at) values(?1,'next.tex','tex',17,?2,'now')",
    "update agent_proposal_undo_sources set source_json='{}' where operation_id=?1",
    "update agent_proposal_application_files set expected_editor_revision=?2 where application_id=?1 and relative_path='main.tex'",
    "create trigger fixture_deny_start before update of status on agent_proposal_applications when old.direction='undo' and new.status='applying' begin select raise(abort,'fixture'); end;",
    "drop trigger fixture_deny_start"
  ],
  "checkpoint": [
    "insert into writing_document_checkpoints(manuscript_id,relative_path,revision,checkpoint_json,updated_at)\n            values(?1,?2,1,?3,'now') on conflict(manuscript_id,relative_path) do update set revision=1,checkpoint_json=excluded.checkpoint_json",
    "select request_id from agent_change_sets where id=?1",
    "create trigger fail_undo_resume before update of status on agent_proposal_applications when new.status='applying' begin select raise(abort,'fixture phase failure'); end;",
    "update agent_proposal_application_files set expected_editor_session=?2 where application_id=?1 and relative_path='main.tex'",
    "update agent_proposal_undo_sources set source_json='{}' where operation_id=?1"
  ],
  "checkpointRollback": [
    "insert into agent_editor_restorations(application_id,relative_path,restore_id,editor_session,expected_revision) values(?1,'main.tex',?2,?3,?4)"
  ],
  "savedRollback": [
    "update manuscript_files set sha256=?1,byte_size=?2 where manuscript_id=?3 and relative_path='main.tex'",
    "update manuscript_files set byte_size=byte_size+1 where manuscript_id=?1 and relative_path='main.tex'",
    "update manuscript_files set byte_size=byte_size-1 where manuscript_id=?1 and relative_path='main.tex'"
  ],
  "terminal": [
    "insert into writing_document_checkpoints(manuscript_id,relative_path,revision,checkpoint_json,updated_at)\n         values(?1,'main.tex',1,?2,'now') on conflict(manuscript_id,relative_path) do update set checkpoint_json=excluded.checkpoint_json",
    "select request_id from agent_change_sets where id=?1",
    "update agent_conversations set archived=1 where id=?1",
    "vacuum into ?1",
    "select checkpoint_json from writing_document_checkpoints"
  ],
  "deletedChat": [
    "select relative_path,revision,checkpoint_json from writing_document_checkpoints order by relative_path"
  ],
  "current": []
} as const;
export function sql(source: keyof typeof resources, index: number): string {const value = resources[source][index]; if (value === undefined) throw new RangeError(`Original publication editor SQL ${source}:${index}`); return value;}
