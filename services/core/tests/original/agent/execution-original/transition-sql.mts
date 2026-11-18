/** Exact original previous-model/context-window/runtime test SQL bytes. */
const resources = {
  "previous": [
    "insert into note_pages(id,title,created_at,updated_at) values ('old-model-note','Note','now','now')",
    "insert into agent_conversation_bindings(conversation_id,resource_kind,resource_id) values (?1,'note','old-model-note')"
  ],
  "usage": [],
  "window": [
    "select durable_count from agent_conversations where id=?1"
  ],
  "runtime": [
    "select count(*), count(checkpoint_json) from agent_context_checkpoints",
    "select count(*) from agent_items",
    "select count(*) from agent_context_checkpoints"
  ],
  "unknown": []
} as const;
export function sql(source: keyof typeof resources, index: number): string {const value = resources[source][index]; if (value === undefined) throw new RangeError(`Original transition SQL ${source}:${index}`); return value;}
