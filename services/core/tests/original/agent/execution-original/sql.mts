/** Exact original execution batch1 SQL bytes. */
const resources = {
  "base": [],
  "instructions": [],
  "images": [],
  "resource": [
    "select durable_count from agent_conversations where id=?1"
  ]
} as const;
export function sql(source: keyof typeof resources, index: number): string {const value = resources[source][index]; if (value === undefined) throw new RangeError(`Original execution SQL ${source}:${index}`); return value;}
