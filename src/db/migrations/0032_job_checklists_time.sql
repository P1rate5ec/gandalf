CREATE TABLE "owner_job_checklist_items" (
	"id" uuid PRIMARY KEY NOT NULL,
	"job_id" uuid NOT NULL,
	"label" text NOT NULL,
	"position" integer NOT NULL,
	"done_at" timestamp with time zone,
	"removed_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "owner_job_checklist_items_label_check" CHECK (char_length("owner_job_checklist_items"."label") between 1 and 200),
	CONSTRAINT "owner_job_checklist_items_position_check" CHECK ("owner_job_checklist_items"."position" >= 0)
);
--> statement-breakpoint
CREATE TABLE "owner_job_checklist_templates" (
	"service_id" text PRIMARY KEY NOT NULL,
	"labels" jsonb NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "owner_job_checklist_templates_service_check" CHECK (char_length("owner_job_checklist_templates"."service_id") between 1 and 200),
	CONSTRAINT "owner_job_checklist_templates_labels_check" CHECK (jsonb_typeof("owner_job_checklist_templates"."labels") = 'array')
);
--> statement-breakpoint
CREATE TABLE "owner_job_time_entries" (
	"id" uuid PRIMARY KEY NOT NULL,
	"job_id" uuid NOT NULL,
	"worker" text NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	"edited_at" timestamp with time zone,
	"removed_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "owner_job_time_entries_worker_check" CHECK ("owner_job_time_entries"."worker" = 'owner'),
	CONSTRAINT "owner_job_time_entries_order_check" CHECK ("owner_job_time_entries"."ended_at" is null or "owner_job_time_entries"."ended_at" >= "owner_job_time_entries"."started_at")
);
--> statement-breakpoint
ALTER TABLE "owner_job_checklist_items" ADD CONSTRAINT "owner_job_checklist_items_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "owner_job_time_entries" ADD CONSTRAINT "owner_job_time_entries_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "owner_job_checklist_items_job_idx" ON "owner_job_checklist_items" USING btree ("job_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "owner_job_time_entries_one_running_idx" ON "owner_job_time_entries" USING btree ("worker") WHERE "owner_job_time_entries"."ended_at" is null and "owner_job_time_entries"."removed_at" is null;--> statement-breakpoint
CREATE INDEX "owner_job_time_entries_job_idx" ON "owner_job_time_entries" USING btree ("job_id","started_at");