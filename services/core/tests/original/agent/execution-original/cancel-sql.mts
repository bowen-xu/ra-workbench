/** Exact original cancellation/fallback/hook/midturn test SQL bytes. */
const resources = {
  "tools": [],
  "cancel": [],
  "fallback": [],
  "validation": [],
  "hooks": [
    "select handler_id from agent_compaction_hook_handlers order by audit_seq",
    "select notification,outcome from agent_compaction_hook_audit order by seq",
    "select outcome from agent_compaction_hook_audit where notification='completed'",
    "select outcome from agent_compaction_hook_handlers order by audit_seq",
    "create trigger reject_audit before insert on agent_compaction_hook_audit when new.stage='{stage}' and new.notification='{notification}' begin select raise(abort,'synthetic storage failure'); end;",
    "select count(*) from agent_compaction_hook_audit where notification='completed'"
  ],
  "mid": [
    "select text from agent_steering_inputs where turn_id=?1 and input_id=?2"
  ],
  "steer": []
} as const;
export function sql(source: keyof typeof resources, index: number): string {const value = resources[source][index]; if (value === undefined) throw new RangeError(`Original cancellation SQL ${source}:${index}`); return value;}
