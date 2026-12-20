CREATE TABLE IF NOT EXISTS "agent_conversation_goal_history" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "conversation_id" TEXT NOT NULL REFERENCES "agent_conversations"("id") ON DELETE CASCADE,
  "objective" TEXT NOT NULL,
  "summary" TEXT,
  "tokens_used" INTEGER NOT NULL DEFAULT 0,
  "time_used_seconds" INTEGER NOT NULL DEFAULT 0,
  "continuation_count" INTEGER NOT NULL DEFAULT 0,
  "created_at_ms" INTEGER NOT NULL,
  "completed_at_ms" INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS "idx_agent_conversation_goal_history_conv_completed"
  ON "agent_conversation_goal_history" ("conversation_id", "completed_at_ms" DESC);

INSERT OR IGNORE INTO "agent_conversation_goal_history" (
  "id",
  "conversation_id",
  "objective",
  "summary",
  "tokens_used",
  "time_used_seconds",
  "continuation_count",
  "created_at_ms",
  "completed_at_ms"
)
SELECT
  'backfill:' || "conversation_id" || ':' || "updated_at_ms",
  "conversation_id",
  "objective",
  "summary",
  "tokens_used",
  "time_used_seconds",
  "continuation_count",
  "created_at_ms",
  "updated_at_ms"
FROM "agent_conversation_goals"
WHERE "status" = 'complete';
