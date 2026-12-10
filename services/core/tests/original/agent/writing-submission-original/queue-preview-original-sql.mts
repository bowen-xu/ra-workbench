/** Exact original queue preview test SQL bytes. */
const resources = {
  "queue": [
    "drop table agent_queue_submission_origins",
    "select count(*) from agent_items",
    "select count(*) from agent_submissions",
    "delete from agent_conversation_bindings where conversation_id=?1"
  ],
  "prepare": [
    "select (select count(*) from agent_submissions where request_id=?1), (select count(*) from data_sql_operation_receipts where operation_id=?1)",
    "update llm_model_routes set model_id='changed-default'"
  ]
} as const;
export function sql(source: keyof typeof resources, index: number): string {
  const value = resources[source][index];
  if (value === undefined) throw new RangeError(`Original queue SQL ${source}:${index}`);
  return value;
}
