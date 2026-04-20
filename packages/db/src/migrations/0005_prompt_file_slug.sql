ALTER TABLE "agent_sessions" ADD COLUMN "prompt_file_slug" text;
ALTER TABLE "agent_sessions" ALTER COLUMN "system_prompt_content" DROP NOT NULL;
