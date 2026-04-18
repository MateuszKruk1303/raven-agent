ALTER TABLE "agent_sessions" ADD COLUMN "parent_session_id" text REFERENCES "agent_sessions"("id") ON DELETE SET NULL;
