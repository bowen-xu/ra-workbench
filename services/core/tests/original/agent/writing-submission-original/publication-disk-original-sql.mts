/** Exact original publication disk/add/recovery/discovery test and shared deletion-helper SQL bytes. */
const resources = {
  "disk": [
    "select count(*) from manuscript_files where relative_path='main.tex'",
    "select sha256 from manuscript_files where relative_path='main.tex'",
    "create trigger fail_index before {event} on manuscript_files begin select raise(abort,'fixture'); end;",
    "select count(*) from manuscript_files where relative_path='main.tex'",
    "drop trigger fail_index;",
    "select count(*) from manuscript_files where relative_path='main.tex'",
    "update manuscript_files set byte_size=byte_size+1 where relative_path='main.tex'"
  ],
  "added": [
    "select byte_size,sha256 from manuscript_files where manuscript_id=?1 and relative_path='new.bin'",
    "create trigger fail_index before insert on manuscript_files when new.relative_path='new.bin' begin select raise(abort,'fixture'); end;",
    "select count(*) from manuscript_files where relative_path='new.bin'",
    "drop trigger fail_index;",
    "select byte_size,sha256 from manuscript_files where manuscript_id=?1 and relative_path='new.bin'",
    "select count(*) from manuscript_files where relative_path='new.bin'"
  ],
  "addedRollback": [
    "create trigger fail_add before insert on manuscript_files when new.relative_path='new.bin' begin select raise(abort,'fixture'); end;",
    "drop trigger fail_add;",
    "select count(*) from manuscript_files where relative_path='new.bin'",
    "create trigger fail_add before insert on manuscript_files when new.relative_path='new.bin' begin select raise(abort,'fixture'); end;",
    "drop trigger fail_add; create trigger fail_restore before update of phase on agent_proposal_application_files when new.phase='restored' begin select raise(abort,'fixture'); end;",
    "drop trigger fail_restore;"
  ],
  "addedUndo": [
    "delete from agent_conversation_bindings where conversation_id=?1"
  ],
  "commands": [
    "create trigger fail_agent_ack before update on manuscript_files begin select raise(abort, 'fixture'); end;",
    "drop trigger fail_agent_ack;",
    "create trigger fail_agent_ack before update on manuscript_files begin select raise(abort, 'fixture'); end;"
  ],
  "removed": [
    "delete from manuscript_files where manuscript_id=?1 and relative_path='main.tex'",
    "select sha256 from manuscript_files where relative_path='main.tex'",
    "create trigger fail_delete before delete on manuscript_files begin select raise(abort,'fixture'); end;",
    "drop trigger fail_delete; create trigger fail_restore before update of phase on agent_proposal_application_files when new.phase='restored' begin select raise(abort,'fixture'); end;",
    "drop trigger fail_restore;",
    "select sha256 from manuscript_files where relative_path='main.tex'"
  ],
  "replaced": [
    "create trigger fail_update before update on manuscript_files begin select raise(abort,'fixture'); end;",
    "drop trigger fail_update;",
    "update manuscript_files set byte_size=11,sha256=?1 where relative_path='main.tex'",
    "create trigger fail_restore before update of phase on agent_proposal_application_files when new.phase='restored' begin select raise(abort,'fixture'); end;",
    "drop trigger fail_restore;",
    "select sha256 from manuscript_files where relative_path='main.tex'"
  ],
  "discovery": [
    "update agent_conversations set archived=1 where id=?1",
    "delete from agent_conversation_bindings where conversation_id=?1",
    "insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values(?1,'manuscript',?2)",
    "vacuum into ?1",
    "drop trigger agent_change_set_baseline_immutable",
    "update agent_change_sets set baseline_json='{}' where id=?1"
  ],
  "deletedChat": [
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
  ]
} as const;
export function sql(source: keyof typeof resources, index: number): string {const value = resources[source][index]; if (value === undefined) throw new RangeError(`Original publication disk SQL ${source}:${index}`); return value;}
