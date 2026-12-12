CREATE TABLE IF NOT EXISTS "agent_runtime_preferences" (
  "key" TEXT PRIMARY KEY NOT NULL,
  "value_json" TEXT NOT NULL CHECK (json_valid("value_json")),
  "updated_at" TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS "agent_conversation_web_access" (
  "conversation_id" TEXT PRIMARY KEY NOT NULL REFERENCES "agent_conversations"("id") ON DELETE CASCADE,
  "mode" TEXT NOT NULL CHECK ("mode" IN ('allow', 'deny')),
  "updated_at" TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
