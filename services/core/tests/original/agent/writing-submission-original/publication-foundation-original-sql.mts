/** Exact original publication/frozen/preflight/rejection/application test SQL bytes. */
const resources = {
  "publication": [
    "pragma foreign_keys=on;\n            create table test_publication_parent(id integer primary key);\n            create table test_publication_child(parent_id integer references test_publication_parent(id) deferrable initially deferred);\n            create trigger test_publication_commit after insert on agent_change_sets begin insert into test_publication_child(parent_id) values (1); end;",
    "create trigger test_publication_abort before insert on agent_change_sets begin select raise(abort,'synthetic failure'); end;",
    "select count(*) from agent_object_staging",
    "select relative_path from content_objects where sha256=?1",
    "select count(*) from content_object_gc_candidates where content_sha256=?1",
    "create trigger fail_proposal before insert on agent_change_sets begin select raise(abort,'fixture'); end;",
    "select count(*) from agent_change_sets",
    "select count(*) from content_object_gc_candidates",
    "drop trigger fail_proposal",
    "insert into agent_object_staging(sha256,byte_size) values(?1,?2)",
    "select count(*) from agent_object_staging",
    "select count(*) from content_object_gc_candidates",
    "select count(*) from agent_change_sets",
    "select count(*) from agent_object_staging",
    "select count(*) from content_objects"
  ],
  "frozen": [
    "update agent_change_sets set status='applied' where id=?1",
    "delete from agent_execution_workspaces where conversation_id=?1 and request_id=?2",
    "select count(*) from content_objects",
    "select count(*) from content_objects",
    "select relative_path from content_objects where sha256=?1",
    "update agent_change_sets set status='rejected' where id=?1",
    "delete from agent_conversation_bindings",
    "insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values(?1,'manuscript',?2)",
    "delete from agent_change_set_files where change_set_id=?1"
  ],
  "preflight": [
    "select relative_path from content_objects where sha256=?1",
    "select target_kind,expected_editor_session,expected_editor_revision from agent_proposal_application_files where application_id=?1",
    "update agent_editor_restorations set expected_revision=?1",
    "vacuum into ?1",
    "update agent_proposal_application_files set result_editor_revision=?2 where application_id=?1"
  ],
  "rejection": [
    "select count(*) from content_object_gc_candidates",
    "select count(*) from agent_change_set_files where change_set_id=?1",
    "update agent_change_sets set status=?1 where id=?2",
    "select status from agent_change_sets where id=?1",
    "update agent_change_sets set status='pending'; delete from agent_conversation_bindings;",
    "select status from agent_change_sets where id=?1",
    "create trigger fail_rejection before update of status on agent_change_sets begin select raise(abort,'fixture'); end;",
    "drop trigger fail_rejection"
  ],
  "application": [
    "update agent_proposal_application_files set phase='dispatched' where application_id=?1",
    "update agent_proposal_applications set status='recovery_required' where id=?1",
    "select status from agent_change_sets where id=?1",
    "select count(*) from agent_proposal_applications",
    "select target_kind,phase from agent_proposal_application_files",
    "select count(*) from agent_proposal_applications",
    "select status from agent_change_sets",
    "create trigger fail_admission before update of status on agent_change_sets when new.status='applying' begin select raise(abort,'fixture'); end;",
    "select count(*) from {table}",
    "select status from agent_change_sets"
  ],
  "progress": [
    "select status from agent_change_sets where id=?1",
    "create trigger fail_finish before update of status on agent_change_sets when new.status='applied' begin select raise(abort,'fixture'); end;",
    "select status from agent_change_sets where id=?1"
  ],
  "rollback": [
    "create trigger fail_rollback before update of status on agent_change_sets when new.status='undone' begin select raise(abort,'fixture'); end;",
    "drop trigger fail_rollback;"
  ],
  "startup": [
    "create trigger deny_recovery before update of status on agent_change_sets when new.status='recovery_required' begin select raise(abort,'fixture'); end;",
    "drop trigger deny_recovery"
  ]
} as const;
export function sql(source: keyof typeof resources, index: number): string {const value = resources[source][index]; if (value === undefined) throw new RangeError(`Original publication foundation SQL ${source}:${index}`); return value;}
