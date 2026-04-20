ALTER TABLE "agent_sessions" DROP COLUMN IF EXISTS "system_prompt_id";
--> statement-breakpoint
ALTER TABLE "agent_sessions" DROP COLUMN IF EXISTS "system_prompt_content";
--> statement-breakpoint
DROP TABLE IF EXISTS "system_prompts";
