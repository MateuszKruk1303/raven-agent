ALTER TABLE "agent_sessions" ADD COLUMN "is_primary" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
CREATE TABLE "agent_schedules" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"is_enabled" boolean DEFAULT true NOT NULL,
	"interval_minutes" integer NOT NULL,
	"mode" text DEFAULT 'create' NOT NULL,
	"session_template" jsonb,
	"target_session_id" text,
	"resume_message" text,
	"last_run_at" timestamp,
	"next_run_at" timestamp NOT NULL,
	"run_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "agent_schedules_next_run_idx" ON "agent_schedules" USING btree ("next_run_at","is_enabled");
