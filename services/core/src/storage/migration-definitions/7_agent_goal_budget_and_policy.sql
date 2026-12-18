CREATE TABLE "agent_conversation_goals_new" (
  "conversation_id" TEXT PRIMARY KEY NOT NULL REFERENCES "agent_conversations"("id") ON DELETE CASCADE,
  "objective" TEXT NOT NULL,
  "status" TEXT NOT NULL CHECK ("status" IN ('active', 'paused', 'blocked', 'budget_limited', 'usage_limited', 'complete')),
  "summary" TEXT,
  "token_budget" INTEGER,
  "tokens_used" INTEGER NOT NULL DEFAULT 0,
  "time_used_seconds" INTEGER NOT NULL DEFAULT 0,
  "continuation_count" INTEGER NOT NULL DEFAULT 0,
  "max_continuations" INTEGER NOT NULL DEFAULT 16,
  "created_at_ms" INTEGER NOT NULL,
  "updated_at_ms" INTEGER NOT NULL
);

INSERT INTO "agent_conversation_goals_new" (
  "conversation_id",
  "objective",
  "status",
  "summary",
  "token_budget",
  "tokens_used",
  "time_used_seconds",
  "continuation_count",
  "max_continuations",
  "created_at_ms",
  "updated_at_ms"
)
SELECT
  "conversation_id",
  "objective",
  "status",
  "summary",
  NULL,
  0,
  0,
  "continuation_count",
  "max_continuations",
  "created_at_ms",
  "updated_at_ms"
FROM "agent_conversation_goals";

DROP TABLE "agent_conversation_goals";
ALTER TABLE "agent_conversation_goals_new" RENAME TO "agent_conversation_goals";

CREATE TABLE IF NOT EXISTS "agent_conversation_goal_policy" (
  "conversation_id" TEXT PRIMARY KEY NOT NULL REFERENCES "agent_conversations"("id") ON DELETE CASCADE,
  "allowed" INTEGER NOT NULL CHECK ("allowed" IN (0, 1)),
  "updated_at" TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
