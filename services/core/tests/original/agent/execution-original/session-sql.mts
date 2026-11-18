/** Exact original session_start five-source SQL bytes. */
const resources = {
  "session": [
    "select contexts_json from agent_compact_hook_contexts where window_id=?1",
    "select outcome from agent_compaction_hook_audit where stage='session_start_compact' and notification='completed'"
  ],
  "process": [
    "select contexts_json from agent_compact_hook_contexts",
    "select contexts_json from agent_compact_hook_contexts",
    "select a.notification,h.outcome from agent_compaction_hook_handlers h join agent_compaction_hook_audit a on a.seq=h.audit_seq order by a.seq,h.display_order"
  ],
  "resume": [
    "insert into note_pages(id,title,created_at,updated_at) values('hook-resume-note','Note','now','now')",
    "select count(*) from agent_compaction_hook_audit where conversation_id=?1 and stage='session_start_compact'"
  ],
  "spill": [
    "select count(*) from agent_compact_hook_contexts",
    "select count(*) from agent_compaction_hook_audit where stage='session_start_compact' and notification='completed'",
    "select contexts_json from agent_compact_hook_contexts"
  ],
  "storage": [
    "pragma foreign_keys=on; create table fixture_parent(id integer primary key); create table fixture_child(id integer references fixture_parent(id) deferrable initially deferred); create trigger fixture_fail after insert on agent_compact_session_start begin insert into fixture_child values(1); end;",
    "pragma foreign_keys=on; create table fixture_parent(id integer primary key); create table fixture_child(id integer references fixture_parent(id) deferrable initially deferred);",
    "create trigger fixture_fail after delete on agent_compact_session_start begin insert into fixture_child values(1); end;"
  ]
} as const;
export function sql(source: keyof typeof resources, index: number): string {const value = resources[source][index]; if (value === undefined) throw new RangeError(`Original session-start SQL ${source}:${index}`); return value;}
