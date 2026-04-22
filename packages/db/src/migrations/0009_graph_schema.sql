ALTER TABLE "agent_sessions" ADD COLUMN "goal" TEXT;
ALTER TABLE "agent_sessions" ADD COLUMN "usage_json" JSONB;

ALTER TABLE "agent_tasks" ADD COLUMN "parent_task_id" TEXT;
ALTER TABLE "agent_tasks" ADD COLUMN "owner_actor_id" TEXT;
ALTER TABLE "agent_tasks" ADD COLUMN "memory_json" JSONB;
ALTER TABLE "agent_tasks" ADD COLUMN "recovery_json" JSONB;

CREATE TABLE "agent_actors" (
  "id" TEXT PRIMARY KEY,
  "session_id" TEXT NOT NULL REFERENCES "agent_sessions"("id") ON DELETE CASCADE,
  "type" TEXT NOT NULL DEFAULT 'agent',
  "name" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'idle',
  "capabilities_json" JSONB,
  "created_at" TIMESTAMP DEFAULT NOW() NOT NULL
);

CREATE TABLE "agent_items" (
  "id" TEXT PRIMARY KEY,
  "session_id" TEXT NOT NULL REFERENCES "agent_sessions"("id") ON DELETE CASCADE,
  "task_id" TEXT REFERENCES "agent_tasks"("id") ON DELETE CASCADE,
  "actor_id" TEXT,
  "type" TEXT NOT NULL,
  "content_json" JSONB NOT NULL DEFAULT '{}',
  "sequence" INTEGER NOT NULL DEFAULT 0,
  "created_at" TIMESTAMP DEFAULT NOW() NOT NULL
);

CREATE TABLE "agent_artifacts" (
  "id" TEXT PRIMARY KEY,
  "session_id" TEXT NOT NULL REFERENCES "agent_sessions"("id") ON DELETE CASCADE,
  "task_id" TEXT REFERENCES "agent_tasks"("id") ON DELETE SET NULL,
  "kind" TEXT NOT NULL DEFAULT 'file',
  "path" TEXT NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  "metadata_json" JSONB,
  "created_at" TIMESTAMP DEFAULT NOW() NOT NULL
);

CREATE TABLE "agent_relations" (
  "id" TEXT PRIMARY KEY,
  "session_id" TEXT NOT NULL REFERENCES "agent_sessions"("id") ON DELETE CASCADE,
  "from_kind" TEXT NOT NULL,
  "from_id" TEXT NOT NULL,
  "relation_type" TEXT NOT NULL,
  "to_kind" TEXT NOT NULL,
  "to_id" TEXT NOT NULL,
  "created_at" TIMESTAMP DEFAULT NOW() NOT NULL
);

CREATE INDEX "agent_actors_session_idx" ON "agent_actors"("session_id");
CREATE INDEX "agent_items_session_idx" ON "agent_items"("session_id");
CREATE INDEX "agent_items_task_idx" ON "agent_items"("task_id");
CREATE INDEX "agent_artifacts_session_idx" ON "agent_artifacts"("session_id");
CREATE INDEX "agent_relations_session_idx" ON "agent_relations"("session_id");
CREATE INDEX "agent_relations_from_idx" ON "agent_relations"("from_id");
