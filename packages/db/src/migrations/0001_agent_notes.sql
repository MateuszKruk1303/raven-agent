CREATE TABLE "agent_notes" (
	"id" text PRIMARY KEY NOT NULL,
	"namespace" text NOT NULL,
	"key" text NOT NULL,
	"content" text NOT NULL,
	"importance" text DEFAULT 'medium' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "agent_notes_namespace_idx" ON "agent_notes" USING btree ("namespace");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_notes_namespace_key_uniq" ON "agent_notes" USING btree ("namespace","key");
