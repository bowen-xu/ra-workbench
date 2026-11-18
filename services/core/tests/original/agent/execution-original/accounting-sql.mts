/** Exact original execution accounting/policy test SQL bytes. */
const resources = {
  "accounting": [
    "pragma foreign_keys=on; create table prefill_fault_parent(id integer primary key); create table prefill_fault_child(id integer references prefill_fault_parent(id) deferrable initially deferred); create trigger prefill_fault after insert on agent_prefill_baselines begin insert into prefill_fault_child values(1); end;",
    "select baseline_json from agent_prefill_baselines where conversation_id=?1"
  ],
  "frozen": [
    "select policy_json from agent_context_policies where turn_id=?1",
    "select policy_json from agent_context_policies where turn_id=?1",
    "select policy_json from agent_context_policies where turn_id=?1",
    "vacuum into ?1",
    "select policy_json from agent_context_policies where turn_id=?1",
    "update agent_context_policies set policy_json=policy_json where turn_id=?1",
    "delete from agent_conversations where id=?1",
    "select count(*) from agent_context_policies",
    "select count(*) from agent_context_policies",
    "insert into agent_context_policies(turn_id,policy_json) values('missing-submission','{}')",
    "insert into agent_context_policies(turn_id,policy_json) values(?1,'{}')",
    "select policy_json from agent_context_policies where turn_id=?1",
    "update agent_context_policies set policy_json=policy_json",
    "delete from agent_conversations where id=?1",
    "select count(*) from agent_context_policies"
  ],
  "transition": []
} as const;
export function sql(source: keyof typeof resources, index: number): string {const value = resources[source][index]; if (value === undefined) throw new RangeError(`Original accounting SQL ${source}:${index}`); return value;}
