CREATE TABLE "owner_agent_approvals" (
	"id" uuid PRIMARY KEY NOT NULL,
	"task_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"tool_call_id" text NOT NULL,
	"action" text NOT NULL,
	"payload_text" text NOT NULL,
	"payload_hash" text NOT NULL,
	"payload_sha256" text NOT NULL,
	"summary" text NOT NULL,
	"requested_by_id" text NOT NULL,
	"state" text DEFAULT 'open' NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"decided_at" timestamp with time zone,
	"decided_by" text,
	"decided_via" text,
	"result_code" text,
	"executed_at" timestamp with time zone,
	CONSTRAINT "owner_agent_approvals_call_key" UNIQUE("run_id","tool_call_id"),
	CONSTRAINT "owner_agent_approvals_state_check" CHECK ("owner_agent_approvals"."state" in ('open', 'approved', 'declined', 'expired', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "owner_agent_events" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "owner_agent_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"task_id" uuid NOT NULL,
	"run_id" uuid,
	"kind" text NOT NULL,
	"ref_id" uuid,
	"speak" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "owner_agent_events_kind_check" CHECK ("owner_agent_events"."kind" in ('task_started', 'agent_started', 'agent_finished', 'question', 'question_answered', 'approval_requested', 'approval_answered', 'session_handover', 'skill_quarantined', 'task_finished'))
);
--> statement-breakpoint
CREATE TABLE "owner_agent_questions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"task_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"tool_call_id" text NOT NULL,
	"question" text NOT NULL,
	"state" text DEFAULT 'open' NOT NULL,
	"answer" text,
	"answered_via" text,
	"answered_at" timestamp with time zone,
	"delivered_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "owner_agent_questions_call_key" UNIQUE("run_id","tool_call_id"),
	CONSTRAINT "owner_agent_questions_state_check" CHECK ("owner_agent_questions"."state" in ('open', 'answered', 'withdrawn'))
);
--> statement-breakpoint
CREATE TABLE "owner_agent_runs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"task_id" uuid NOT NULL,
	"parent_run_id" uuid,
	"parent_tool_call_id" text,
	"parent_index" integer,
	"specialist_id" uuid,
	"title" text NOT NULL,
	"brief" text NOT NULL,
	"state" text DEFAULT 'running' NOT NULL,
	"step_count" integer DEFAULT 0 NOT NULL,
	"turn_count" integer DEFAULT 0 NOT NULL,
	"tokens" integer DEFAULT 0 NOT NULL,
	"active_ms" integer DEFAULT 0 NOT NULL,
	"result_text" text,
	"error_code" text,
	"created_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "owner_agent_runs_dispatch_key" UNIQUE("parent_run_id","parent_tool_call_id","parent_index"),
	CONSTRAINT "owner_agent_runs_state_check" CHECK ("owner_agent_runs"."state" in ('running', 'waiting_approval', 'waiting_owner', 'done', 'failed', 'stopped', 'over_budget'))
);
--> statement-breakpoint
CREATE TABLE "owner_agent_sessions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"run_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"prior_session_id" uuid,
	"compactions" integer DEFAULT 0 NOT NULL,
	"handover" text,
	"messages" jsonb NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"closed_at" timestamp with time zone,
	CONSTRAINT "owner_agent_sessions_run_seq_key" UNIQUE("run_id","seq")
);
--> statement-breakpoint
CREATE TABLE "owner_agent_skills" (
	"id" uuid PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"source" text NOT NULL,
	"description" text NOT NULL,
	"content_sha256" text NOT NULL,
	"findings" jsonb NOT NULL,
	"state" text DEFAULT 'quarantined' NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"decided_at" timestamp with time zone,
	CONSTRAINT "owner_agent_skills_hash_key" UNIQUE("content_sha256"),
	CONSTRAINT "owner_agent_skills_state_check" CHECK ("owner_agent_skills"."state" in ('quarantined', 'approved', 'refused'))
);
--> statement-breakpoint
CREATE TABLE "owner_agent_specialists" (
	"id" uuid PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"purpose" text NOT NULL,
	"instructions" text NOT NULL,
	"tools" jsonb NOT NULL,
	"skills" jsonb NOT NULL,
	"use_count" integer DEFAULT 0 NOT NULL,
	"last_used_at" timestamp with time zone,
	"created_by_task_id" uuid,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "owner_agent_specialists_name_key" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE "owner_agent_steps" (
	"id" uuid PRIMARY KEY NOT NULL,
	"task_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"kind" text NOT NULL,
	"tool_name" text,
	"tool_call_id" text,
	"text" text,
	"args" jsonb,
	"result" jsonb,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "owner_agent_steps_run_seq_key" UNIQUE("run_id","seq"),
	CONSTRAINT "owner_agent_steps_kind_check" CHECK ("owner_agent_steps"."kind" in ('model', 'tool_call', 'tool_result', 'approval', 'note'))
);
--> statement-breakpoint
CREATE TABLE "owner_agent_tasks" (
	"id" uuid PRIMARY KEY NOT NULL,
	"conversation_id" uuid NOT NULL,
	"source" text NOT NULL,
	"request" text NOT NULL,
	"state" text DEFAULT 'running' NOT NULL,
	"runner_id" text NOT NULL,
	"heartbeat_at" timestamp with time zone NOT NULL,
	"stop_requested_at" timestamp with time zone,
	"turn_count" integer DEFAULT 0 NOT NULL,
	"input_tokens" integer DEFAULT 0 NOT NULL,
	"output_tokens" integer DEFAULT 0 NOT NULL,
	"final_text" text,
	"error_code" text,
	"created_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "owner_agent_tasks_state_check" CHECK ("owner_agent_tasks"."state" in ('running', 'waiting_approval', 'waiting_owner', 'done', 'failed', 'stopped', 'over_budget')),
	CONSTRAINT "owner_agent_tasks_source_check" CHECK ("owner_agent_tasks"."source" in ('assistant_page', 'terminal', 'voice'))
);
--> statement-breakpoint
ALTER TABLE "owner_agent_approvals" ADD CONSTRAINT "owner_agent_approvals_task_id_owner_agent_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."owner_agent_tasks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "owner_agent_approvals" ADD CONSTRAINT "owner_agent_approvals_run_id_owner_agent_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."owner_agent_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "owner_agent_questions" ADD CONSTRAINT "owner_agent_questions_task_id_owner_agent_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."owner_agent_tasks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "owner_agent_questions" ADD CONSTRAINT "owner_agent_questions_run_id_owner_agent_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."owner_agent_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "owner_agent_runs" ADD CONSTRAINT "owner_agent_runs_task_id_owner_agent_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."owner_agent_tasks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "owner_agent_runs" ADD CONSTRAINT "owner_agent_runs_specialist_id_owner_agent_specialists_id_fk" FOREIGN KEY ("specialist_id") REFERENCES "public"."owner_agent_specialists"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "owner_agent_sessions" ADD CONSTRAINT "owner_agent_sessions_run_id_owner_agent_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."owner_agent_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "owner_agent_steps" ADD CONSTRAINT "owner_agent_steps_task_id_owner_agent_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."owner_agent_tasks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "owner_agent_steps" ADD CONSTRAINT "owner_agent_steps_run_id_owner_agent_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."owner_agent_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "owner_agent_approvals_task_idx" ON "owner_agent_approvals" USING btree ("task_id");--> statement-breakpoint
CREATE INDEX "owner_agent_runs_task_idx" ON "owner_agent_runs" USING btree ("task_id");--> statement-breakpoint
CREATE INDEX "owner_agent_steps_task_idx" ON "owner_agent_steps" USING btree ("task_id");--> statement-breakpoint
CREATE INDEX "owner_agent_tasks_created_idx" ON "owner_agent_tasks" USING btree ("created_at");