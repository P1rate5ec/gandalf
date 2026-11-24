CREATE TABLE "owner_alerts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"call_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"acknowledged_at" timestamp with time zone,
	"acknowledged_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "owner_alerts_call_id_kind_key" UNIQUE("call_id","kind"),
	CONSTRAINT "owner_alerts_kind_check" CHECK ("owner_alerts"."kind" in ('emergency')),
	CONSTRAINT "owner_alerts_status_check" CHECK ("owner_alerts"."status" in ('queued', 'sent', 'failed', 'cancelled')),
	CONSTRAINT "owner_alerts_acknowledged_check" CHECK (("owner_alerts"."acknowledged_at" is null) = ("owner_alerts"."acknowledged_by" is null))
);
--> statement-breakpoint
ALTER TABLE "owner_alerts" ADD CONSTRAINT "owner_alerts_call_id_calls_id_fk" FOREIGN KEY ("call_id") REFERENCES "public"."calls"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "owner_alerts" ADD CONSTRAINT "owner_alerts_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE no action ON UPDATE no action;