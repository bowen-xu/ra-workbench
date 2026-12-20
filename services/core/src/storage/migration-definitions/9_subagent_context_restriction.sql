ALTER TABLE "agent_subagent_bindings" ADD COLUMN "context_restriction_json" TEXT;

UPDATE "agent_subagent_bindings"
   SET "context_restriction_json" = '{"maxAccess":"readOnly"}'
 WHERE "agent_type" = 'explorer'
   AND "context_restriction_json" IS NULL;
