/** Exact original runtime context/queue/steering test SQL bytes. */
const resources = {
  "runtime": [
    "select count(*) from data_sql_operation_receipts"
  ],
  "host": [
    "insert into manuscript_files(manuscript_id,relative_path,file_kind,byte_size,sha256,modified_at) values(?1,?2,?3,1,?4,'frozen-time')",
    "delete from manuscript_files where manuscript_id=?1",
    "delete from manuscript_files where manuscript_id=?1 and relative_path='image-256.png'",
    "delete from agent_conversation_bindings where conversation_id=?1",
    "update manuscript_files set byte_size=byte_size+1 where manuscript_id=?1"
  ],
  "pause": [],
  "queued": [
    "select count(*) from {table} where {field}=?1",
    "update llm_model_routes set model_id='changed-default'",
    "select count(*) from agent_compaction_preparations where request_id=?1"
  ],
  "trusted": [],
  "transport": [],
  "steering": [
    "delete from agent_conversation_bindings where conversation_id=?1",
    "select count(*) from agent_steering_inputs"
  ]
} as const;
export function sql(source: keyof typeof resources, index: number): string {const value = resources[source][index]; if (value === undefined) throw new RangeError(`Original runtime SQL ${source}:${index}`); return value;}
