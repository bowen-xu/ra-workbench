CREATE TABLE IF NOT EXISTS "agent_subagent_bindings" (
  "conversation_id" TEXT PRIMARY KEY NOT NULL REFERENCES "agent_conversations"("id") ON DELETE CASCADE,
  "parent_conversation_id" TEXT NOT NULL REFERENCES "agent_conversations"("id") ON DELETE CASCADE,
  "parent_turn_id" TEXT NOT NULL,
  "call_id" TEXT NOT NULL,
  "title" TEXT NOT NULL CHECK (length(trim("title")) BETWEEN 1 AND 180),
  "agent_type" TEXT NOT NULL DEFAULT 'explorer' CHECK ("agent_type" IN ('explorer', 'worker', 'default')),
  "focus_label" TEXT,
  "summary_text" TEXT,
  "closed_at" TEXT,
  "created_at" TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS "idx_agent_subagent_bindings_parent_open"
  ON "agent_subagent_bindings"("parent_conversation_id", "closed_at", "created_at" DESC);

DROP VIEW IF EXISTS "agent_internal_conversation_bindings";
CREATE VIEW "agent_internal_conversation_bindings" AS
SELECT "conversation_id" FROM "agent_paper_analysis_bindings"
UNION
SELECT "conversation_id" FROM "agent_legacy_ai_run_bindings"
UNION
SELECT "conversation_id" FROM "agent_subagent_bindings";
