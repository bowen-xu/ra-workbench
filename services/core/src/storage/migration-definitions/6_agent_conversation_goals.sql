CREATE TABLE IF NOT EXISTS "agent_conversation_goals" (
  "conversation_id" TEXT PRIMARY KEY NOT NULL REFERENCES "agent_conversations"("id") ON DELETE CASCADE,
  "objective" TEXT NOT NULL,
  "status" TEXT NOT NULL CHECK ("status" IN ('active', 'paused', 'blocked', 'budget_limited', 'complete')),
  "summary" TEXT,
  "continuation_count" INTEGER NOT NULL DEFAULT 0,
  "max_continuations" INTEGER NOT NULL DEFAULT 16,
  "created_at_ms" INTEGER NOT NULL,
  "updated_at_ms" INTEGER NOT NULL
);
