CREATE TABLE "owner_routine_runs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"routine_id" uuid NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"trigger" text NOT NULL,
	"missed" integer DEFAULT 0 NOT NULL,
	"state" text DEFAULT 'due' NOT NULL,
	"task_id" uuid,
	"result" text,
	"created_at" timestamp with time zone NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	CONSTRAINT "owner_routine_runs_due_key" UNIQUE("routine_id","trigger","due_at"),
	CONSTRAINT "owner_routine_runs_state_check" CHECK ("owner_routine_runs"."state" in ('due', 'running', 'waiting_approval', 'done', 'failed', 'stopped', 'cancelled')),
	CONSTRAINT "owner_routine_runs_trigger_check" CHECK ("owner_routine_runs"."trigger" in ('schedule', 'run_now')),
	CONSTRAINT "owner_routine_runs_missed_check" CHECK ("owner_routine_runs"."missed" >= 0),
	CONSTRAINT "owner_routine_runs_task_check" CHECK ("owner_routine_runs"."state" in ('due', 'cancelled') or "owner_routine_runs"."task_id" is not null)
);
--> statement-breakpoint
CREATE TABLE "owner_routines" (
	"id" uuid PRIMARY KEY NOT NULL,
	"instruction" text NOT NULL,
	"schedule" jsonb NOT NULL,
	"timezone" text NOT NULL,
	"read_back" text NOT NULL,
	"state" text DEFAULT 'active' NOT NULL,
	"next_run_at" timestamp with time zone,
	"last_run_at" timestamp with time zone,
	"created_via" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "owner_routines_state_check" CHECK ("owner_routines"."state" in ('active', 'paused', 'deleted')),
	CONSTRAINT "owner_routines_via_check" CHECK ("owner_routines"."created_via" in ('owner_phone', 'assistant', 'inspection_ui')),
	CONSTRAINT "owner_routines_next_check" CHECK (("owner_routines"."state" = 'active') = ("owner_routines"."next_run_at" is not null)),
	CONSTRAINT "owner_routines_deleted_check" CHECK (("owner_routines"."state" = 'deleted') = ("owner_routines"."deleted_at" is not null)),
	CONSTRAINT "owner_routines_instruction_check" CHECK (length("owner_routines"."instruction") between 1 and 500)
);
--> statement-breakpoint
ALTER TABLE "owner_agent_events" DROP CONSTRAINT "owner_agent_events_kind_check";--> statement-breakpoint
ALTER TABLE "owner_agent_tasks" DROP CONSTRAINT "owner_agent_tasks_source_check";--> statement-breakpoint
ALTER TABLE "owner_routine_runs" ADD CONSTRAINT "owner_routine_runs_routine_id_owner_routines_id_fk" FOREIGN KEY ("routine_id") REFERENCES "public"."owner_routines"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "owner_routine_runs_one_live" ON "owner_routine_runs" USING btree ("routine_id") WHERE "owner_routine_runs"."state" in ('due', 'running', 'waiting_approval');--> statement-breakpoint
CREATE INDEX "owner_routine_runs_routine_idx" ON "owner_routine_runs" USING btree ("routine_id","created_at");--> statement-breakpoint
CREATE INDEX "owner_routine_runs_state_idx" ON "owner_routine_runs" USING btree ("state");--> statement-breakpoint
CREATE INDEX "owner_routines_next_idx" ON "owner_routines" USING btree ("state","next_run_at");--> statement-breakpoint
ALTER TABLE "owner_agent_events" ADD CONSTRAINT "owner_agent_events_kind_check" CHECK ("owner_agent_events"."kind" in ('task_started', 'agent_started', 'agent_finished', 'question', 'question_answered', 'approval_requested', 'approval_answered', 'session_handover', 'skill_quarantined', 'task_finished', 'reminder', 'briefing', 'debrief', 'routine_result'));--> statement-breakpoint
ALTER TABLE "owner_agent_tasks" ADD CONSTRAINT "owner_agent_tasks_source_check" CHECK ("owner_agent_tasks"."source" in ('assistant_page', 'terminal', 'voice', 'schedule', 'owner_phone', 'recurring'));