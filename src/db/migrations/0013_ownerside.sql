CREATE TABLE "fact_proposals" (
	"id" uuid PRIMARY KEY NOT NULL,
	"path" text NOT NULL,
	"value_json" text NOT NULL,
	"words" text NOT NULL,
	"source" text NOT NULL,
	"open_question" text,
	"unanswered_id" uuid,
	"state" text DEFAULT 'proposed' NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"decided_at" timestamp with time zone,
	"file_sha256" text,
	CONSTRAINT "fact_proposals_state_check" CHECK ("fact_proposals"."state" in ('proposed', 'confirmed', 'declined', 'superseded')),
	CONSTRAINT "fact_proposals_source_check" CHECK ("fact_proposals"."source" in ('onboarding', 'assistant', 'inspection_ui')),
	CONSTRAINT "fact_proposals_confirmed_check" CHECK (("fact_proposals"."state" = 'confirmed') = ("fact_proposals"."file_sha256" is not null))
);
--> statement-breakpoint
CREATE TABLE "owner_agent_schedule_fires" (
	"schedule_key" text NOT NULL,
	"due_key" text NOT NULL,
	"fired_at" timestamp with time zone NOT NULL,
	CONSTRAINT "owner_agent_schedule_fires_schedule_key_due_key_pk" PRIMARY KEY("schedule_key","due_key")
);
--> statement-breakpoint
CREATE TABLE "owner_agent_schedules" (
	"id" uuid PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"text" text NOT NULL,
	"state" text DEFAULT 'active' NOT NULL,
	"timezone" text NOT NULL,
	"repeat" jsonb,
	"next_at" timestamp with time zone,
	"last_fired_at" timestamp with time zone,
	"last_task_id" uuid,
	"created_by_task_id" uuid,
	"created_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	CONSTRAINT "owner_agent_schedules_kind_check" CHECK ("owner_agent_schedules"."kind" in ('reminder', 'standing')),
	CONSTRAINT "owner_agent_schedules_state_check" CHECK ("owner_agent_schedules"."state" in ('active', 'done', 'cancelled')),
	CONSTRAINT "owner_agent_schedules_next_check" CHECK (("owner_agent_schedules"."state" = 'active') = ("owner_agent_schedules"."next_at" is not null)),
	CONSTRAINT "owner_agent_schedules_repeat_check" CHECK (("owner_agent_schedules"."kind" = 'standing') = ("owner_agent_schedules"."repeat" is not null))
);
--> statement-breakpoint
CREATE TABLE "unanswered_hits" (
	"source_kind" text NOT NULL,
	"source_id" uuid NOT NULL,
	"question_id" uuid NOT NULL,
	"call_id" uuid,
	"at" timestamp with time zone NOT NULL,
	CONSTRAINT "unanswered_hits_source_kind_source_id_pk" PRIMARY KEY("source_kind","source_id"),
	CONSTRAINT "unanswered_hits_source_check" CHECK ("unanswered_hits"."source_kind" in ('tool', 'lead_service', 'lead_area'))
);
--> statement-breakpoint
CREATE TABLE "unanswered_questions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"dedupe_key" text NOT NULL,
	"label" text NOT NULL,
	"state" text DEFAULT 'open' NOT NULL,
	"first_at" timestamp with time zone NOT NULL,
	"last_at" timestamp with time zone NOT NULL,
	"proposal_id" uuid,
	CONSTRAINT "unanswered_questions_key" UNIQUE("kind","dedupe_key"),
	CONSTRAINT "unanswered_questions_kind_check" CHECK ("unanswered_questions"."kind" in ('fact', 'service', 'area', 'product')),
	CONSTRAINT "unanswered_questions_state_check" CHECK ("unanswered_questions"."state" in ('open', 'answered', 'dismissed'))
);
--> statement-breakpoint
ALTER TABLE "owner_agent_events" DROP CONSTRAINT "owner_agent_events_kind_check";--> statement-breakpoint
ALTER TABLE "owner_agent_tasks" DROP CONSTRAINT "owner_agent_tasks_source_check";--> statement-breakpoint
ALTER TABLE "owner_agent_events" ALTER COLUMN "task_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "fact_proposals" ADD CONSTRAINT "fact_proposals_unanswered_id_unanswered_questions_id_fk" FOREIGN KEY ("unanswered_id") REFERENCES "public"."unanswered_questions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unanswered_hits" ADD CONSTRAINT "unanswered_hits_question_id_unanswered_questions_id_fk" FOREIGN KEY ("question_id") REFERENCES "public"."unanswered_questions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "unanswered_hits" ADD CONSTRAINT "unanswered_hits_call_id_calls_id_fk" FOREIGN KEY ("call_id") REFERENCES "public"."calls"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "fact_proposals_state_idx" ON "fact_proposals" USING btree ("state","created_at");--> statement-breakpoint
CREATE INDEX "owner_agent_schedules_next_idx" ON "owner_agent_schedules" USING btree ("state","next_at");--> statement-breakpoint
CREATE INDEX "unanswered_hits_question_idx" ON "unanswered_hits" USING btree ("question_id");--> statement-breakpoint
ALTER TABLE "owner_agent_events" ADD CONSTRAINT "owner_agent_events_kind_check" CHECK ("owner_agent_events"."kind" in ('task_started', 'agent_started', 'agent_finished', 'question', 'question_answered', 'approval_requested', 'approval_answered', 'session_handover', 'skill_quarantined', 'task_finished', 'reminder', 'briefing', 'debrief'));--> statement-breakpoint
ALTER TABLE "owner_agent_tasks" ADD CONSTRAINT "owner_agent_tasks_source_check" CHECK ("owner_agent_tasks"."source" in ('assistant_page', 'terminal', 'voice', 'schedule'));