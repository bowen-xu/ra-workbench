/** Exact original token-budget test SQL bytes; no SQL executed during source transfer. */
const resources = {
  "budget": [],
  "guidance": [],
  "initial": [
    "select count(*) from agent_initial_window_metadata",
    "insert into note_pages(id,title,created_at,updated_at) values ('note','Note','now','now')",
    "insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values (?1,'note','note')",
    "create trigger fail_snapshot_fork before insert on agent_initial_window_metadata begin select raise(abort,'fixture snapshot fork failure'); end;",
    "select exists(select 1 from agent_conversations where id=?1)",
    "drop trigger fail_snapshot_fork"
  ],
  "resume": [],
  "hooks": [],
  "prompts": [
    "select count(*) from agent_context_fragments",
    "create trigger fail_fragment_insert before insert on agent_context_fragments begin select raise(abort, 'fixture write failure'); end;",
    "select count(*) from agent_context_fragments",
    "select fragments_json from agent_context_fragments"
  ],
  "fork": [
    "insert into note_pages(id,title,created_at,updated_at) values ('note','Note','now','now')",
    "insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values (?1,'note','note')",
    "select window_id from agent_initial_context_windows order by conversation_id"
  ],
  "storage": [
    "pragma foreign_keys=on; create table fixture_parent(id integer primary key); create table fixture_child(id integer references fixture_parent(id) deferrable initially deferred); create trigger fixture_fail after insert on agent_initial_context_windows begin insert into fixture_child values(1); end;",
    "pragma foreign_keys=on; create table fixture_parent(id integer primary key); create table fixture_child(id integer references fixture_parent(id) deferrable initially deferred); create trigger fixture_fail after insert on agent_context_fragments begin insert into fixture_child values(1); end;"
  ],
  "tools": []
} as const;
export function sql(source: keyof typeof resources, index: number): string {const value = resources[source][index]; if (value === undefined) throw new RangeError(`Original token-budget SQL ${source}:${index}`); return value;}
