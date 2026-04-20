DROP TABLE IF EXISTS "tools";
--> statement-breakpoint
ALTER TABLE "agent_sessions" DROP COLUMN IF EXISTS "enabled_tool_ids";
