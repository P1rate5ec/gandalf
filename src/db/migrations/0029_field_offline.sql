CREATE TABLE "owner_agent_phone_idempotency" (
	"device_id" uuid NOT NULL,
	"key" text NOT NULL,
	"route" text NOT NULL,
	"request_sha256" text NOT NULL,
	"state" text NOT NULL,
	"status" integer,
	"response" text,
	"created_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "owner_agent_phone_idempotency_pkey" PRIMARY KEY("device_id","key"),
	CONSTRAINT "owner_agent_phone_idempotency_key_check" CHECK ("owner_agent_phone_idempotency"."key" ~ '^[A-Za-z0-9_-]{16,64}$'),
	CONSTRAINT "owner_agent_phone_idempotency_route_check" CHECK (char_length("owner_agent_phone_idempotency"."route") between 1 and 120),
	CONSTRAINT "owner_agent_phone_idempotency_sha_check" CHECK ("owner_agent_phone_idempotency"."request_sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "owner_agent_phone_idempotency_state_check" CHECK ("owner_agent_phone_idempotency"."state" in ('running', 'done') and ("owner_agent_phone_idempotency"."state" = 'done') = ("owner_agent_phone_idempotency"."status" is not null and "owner_agent_phone_idempotency"."response" is not null and "owner_agent_phone_idempotency"."finished_at" is not null)),
	CONSTRAINT "owner_agent_phone_idempotency_status_check" CHECK ("owner_agent_phone_idempotency"."status" is null or "owner_agent_phone_idempotency"."status" between 200 and 299),
	CONSTRAINT "owner_agent_phone_idempotency_response_check" CHECK ("owner_agent_phone_idempotency"."response" is null or char_length("owner_agent_phone_idempotency"."response") <= 4000)
);
--> statement-breakpoint
CREATE TABLE "owner_job_notes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"job_id" uuid NOT NULL,
	"body" text NOT NULL,
	"source" text NOT NULL,
	"device_id" uuid,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "owner_job_notes_body_check" CHECK (char_length("owner_job_notes"."body") between 1 and 2000),
	CONSTRAINT "owner_job_notes_source_check" CHECK ("owner_job_notes"."source" in ('typed', 'voice'))
);
--> statement-breakpoint
ALTER TABLE "owner_agent_phone_idempotency" ADD CONSTRAINT "owner_agent_phone_idempotency_device_id_owner_agent_phone_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."owner_agent_phone_devices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "owner_job_notes" ADD CONSTRAINT "owner_job_notes_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "owner_job_notes" ADD CONSTRAINT "owner_job_notes_device_id_owner_agent_phone_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."owner_agent_phone_devices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "owner_agent_phone_idempotency_created_idx" ON "owner_agent_phone_idempotency" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "owner_job_notes_job_idx" ON "owner_job_notes" USING btree ("job_id","created_at");