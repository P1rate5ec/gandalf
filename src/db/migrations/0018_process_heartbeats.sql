CREATE TABLE "process_heartbeats" (
	"name" text PRIMARY KEY NOT NULL,
	"last_ok_at" timestamp with time zone,
	"last_error_kind" text,
	"updated_at" timestamp with time zone NOT NULL,
	"state" text,
	CONSTRAINT "process_heartbeats_name_check" CHECK ("process_heartbeats"."name" in ('follow_up_clock', 'delivery_worker')),
	CONSTRAINT "process_heartbeats_error_check" CHECK ("process_heartbeats"."last_error_kind" is null or "process_heartbeats"."last_error_kind" in ('switches_unreadable', 'database', 'unexpected', 'provider_refused')),
	CONSTRAINT "process_heartbeats_state_check" CHECK (("process_heartbeats"."name" = 'delivery_worker' and "process_heartbeats"."state" is not null and "process_heartbeats"."state" in ('on', 'off')) or ("process_heartbeats"."name" = 'follow_up_clock' and "process_heartbeats"."state" is null))
);
--> statement-breakpoint
ALTER TABLE "process_heartbeats" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "heartbeats_read" ON "process_heartbeats" AS PERMISSIVE FOR SELECT TO public USING (true);--> statement-breakpoint
CREATE POLICY "heartbeats_insert" ON "process_heartbeats" AS PERMISSIVE FOR INSERT TO public WITH CHECK ("name" = 'delivery_worker' or pg_catalog.has_table_privilege(current_user, 'public.follow_up_switches', 'UPDATE'));--> statement-breakpoint
CREATE POLICY "heartbeats_update" ON "process_heartbeats" AS PERMISSIVE FOR UPDATE TO public USING ("name" = 'delivery_worker' or pg_catalog.has_table_privilege(current_user, 'public.follow_up_switches', 'UPDATE')) WITH CHECK ("name" = 'delivery_worker' or pg_catalog.has_table_privilege(current_user, 'public.follow_up_switches', 'UPDATE'));