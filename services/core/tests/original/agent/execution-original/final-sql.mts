/** Exact original manual reset/fork/skill test SQL bytes. */
const resources = {
  "manual": [],
  "empty": [],
  "persistence": [],
  "reset": [
    "create trigger reject_reset before insert on agent_context_checkpoints begin select raise(abort, 'synthetic storage failure'); end;"
  ],
  "catalog": [],
  "fork": [
    "insert into note_pages(id,title,created_at,updated_at) values ('note','Note','now','now')",
    "drop table agent_fork_turn_sources",
    "update agent_fork_turn_sources set context_snapshot_id=?1 where conversation_id=?2 and turn_id=?3"
  ],
  "forkCompact": [
    "insert into note_pages(id,title,created_at,updated_at) values ('note','Note','now','now')"
  ],
  "skills": []
} as const;
export function sql(source: keyof typeof resources, index: number): string {const value = resources[source][index]; if (value === undefined) throw new RangeError(`Original final execution SQL ${source}:${index}`); return value;}
