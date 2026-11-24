CREATE TABLE "campaign_run_members" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"source_id" text NOT NULL,
	"subject_id" text NOT NULL,
	"occurrence" text NOT NULL,
	CONSTRAINT "campaign_run_members_key" UNIQUE("run_id","subject_id","occurrence")
);
--> statement-breakpoint
CREATE TABLE "campaign_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"trigger_id" text NOT NULL,
	"announcement_id" uuid,
	"status" text DEFAULT 'prepared' NOT NULL,
	"audience_count" integer NOT NULL,
	"templates" jsonb NOT NULL,
	"approved_by" text,
	"approved_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "campaign_runs_status_check" CHECK ("campaign_runs"."status" in ('prepared', 'approved', 'cancelled')),
	CONSTRAINT "campaign_runs_approved_check" CHECK ("campaign_runs"."status" <> 'approved' or ("campaign_runs"."approved_by" is not null and "campaign_runs"."approved_at" is not null and "campaign_runs"."expires_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "follow_up_outbox" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"queue_id" uuid NOT NULL,
	"trigger_id" text NOT NULL,
	"contact_id" uuid,
	"channel" text NOT NULL,
	"to_address" text NOT NULL,
	"body" text NOT NULL,
	"payload_hash" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"simulated" boolean DEFAULT true NOT NULL,
	"delivered_at" timestamp with time zone NOT NULL,
	CONSTRAINT "follow_up_outbox_idempotency_key_key" UNIQUE("idempotency_key"),
	CONSTRAINT "follow_up_outbox_simulated_check" CHECK ("follow_up_outbox"."simulated"),
	CONSTRAINT "follow_up_outbox_channel_check" CHECK ("follow_up_outbox"."channel" in ('sms', 'email'))
);
--> statement-breakpoint
CREATE TABLE "follow_up_owner_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"contact_id" uuid,
	"source_id" text,
	"at" timestamp with time zone NOT NULL,
	"recorded_by" text NOT NULL,
	CONSTRAINT "follow_up_owner_events_kind_check" CHECK ("follow_up_owner_events"."kind" in ('declined', 'owner_acknowledged', 'invalid_number_or_bounce'))
);
--> statement-breakpoint
CREATE TABLE "follow_up_queue" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"trigger_id" text NOT NULL,
	"function_number" integer,
	"switch_key" text,
	"idempotency_key" text NOT NULL,
	"contact_ref" text NOT NULL,
	"contact_id" uuid,
	"source_id" text NOT NULL,
	"subject_id" text NOT NULL,
	"occurrence" text NOT NULL,
	"run_id" uuid,
	"channel" text NOT NULL,
	"address" text NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"state" text DEFAULT 'queued' NOT NULL,
	"leased_until" timestamp with time zone,
	"lease_owner" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"claims" integer DEFAULT 0 NOT NULL,
	"closed_reason" text,
	"last_error_code" text,
	"payload_hash" text,
	"payload_sha256" text,
	"sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "follow_up_queue_idempotency_key_key" UNIQUE("idempotency_key"),
	CONSTRAINT "follow_up_queue_state_check" CHECK ("follow_up_queue"."state" in ('queued', 'leased', 'pending_approval', 'sent', 'skipped', 'dead')),
	CONSTRAINT "follow_up_queue_channel_check" CHECK ("follow_up_queue"."channel" in ('sms', 'email')),
	CONSTRAINT "follow_up_queue_lease_check" CHECK (("follow_up_queue"."state" = 'leased') = ("follow_up_queue"."leased_until" is not null)),
	CONSTRAINT "follow_up_queue_counts_check" CHECK ("follow_up_queue"."attempts" >= 0 and "follow_up_queue"."claims" >= 0)
);
--> statement-breakpoint
CREATE TABLE "follow_up_settings" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"changed_by" text NOT NULL,
	"changed_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "follow_up_switches" (
	"switch_key" text PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"changed_by" text NOT NULL,
	"changed_at" timestamp with time zone NOT NULL,
	CONSTRAINT "follow_up_switches_key_check" CHECK ("follow_up_switches"."switch_key" ~ '^automations[.][a-z0-9_]+[.]enabled$')
);
--> statement-breakpoint
CREATE TABLE "follow_up_task_keys" (
	"dedupe_key" text PRIMARY KEY NOT NULL,
	"task_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"detail" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "inbound_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"channel" text NOT NULL,
	"provider" text NOT NULL,
	"provider_message_id" text NOT NULL,
	"from_address" text NOT NULL,
	"from_normal" text,
	"contact_id" uuid,
	"body" text NOT NULL,
	"classification" text NOT NULL,
	"received_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inbound_messages_provider_key" UNIQUE("provider","provider_message_id"),
	CONSTRAINT "inbound_messages_channel_check" CHECK ("inbound_messages"."channel" in ('sms', 'email')),
	CONSTRAINT "inbound_messages_classification_check" CHECK ("inbound_messages"."classification" in ('stop', 'stop_uncertain', 'help', 'other'))
);
--> statement-breakpoint
CREATE TABLE "message_consents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"contact_id" uuid NOT NULL,
	"address" text NOT NULL,
	"channel" text NOT NULL,
	"purpose" text NOT NULL,
	"status" text NOT NULL,
	"source" text NOT NULL,
	"wording_version" text NOT NULL,
	"recorded_by" text NOT NULL,
	"recorded_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "message_consents_channel_check" CHECK ("message_consents"."channel" in ('sms', 'email')),
	CONSTRAINT "message_consents_purpose_check" CHECK ("message_consents"."purpose" in ('transactional', 'service', 'marketing')),
	CONSTRAINT "message_consents_status_check" CHECK ("message_consents"."status" in ('given', 'declined')),
	CONSTRAINT "message_consents_source_check" CHECK ("message_consents"."source" in ('call', 'web_form', 'paper', 'in_person', 'message'))
);
--> statement-breakpoint
CREATE TABLE "message_opt_outs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"address" text NOT NULL,
	"contact_id" uuid,
	"kind" text NOT NULL,
	"source" text NOT NULL,
	"clears_event_id" uuid,
	"at" timestamp with time zone NOT NULL,
	CONSTRAINT "message_opt_outs_kind_check" CHECK ("message_opt_outs"."kind" in ('stop_keyword', 'owner_console_opt_out', 'opt_in', 'owner_cleared_opt_out')),
	CONSTRAINT "message_opt_outs_source_check" CHECK (("message_opt_outs"."kind" = 'stop_keyword' and "message_opt_outs"."source" = 'inbound') or ("message_opt_outs"."kind" <> 'stop_keyword' and "message_opt_outs"."source" = 'owner_console')),
	CONSTRAINT "message_opt_outs_clears_check" CHECK (("message_opt_outs"."kind" = 'owner_cleared_opt_out') = ("message_opt_outs"."clears_event_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "message_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"trigger_id" text NOT NULL,
	"channel" text NOT NULL,
	"version" integer NOT NULL,
	"body" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"approved_by" text,
	"approved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "message_templates_version_key" UNIQUE("trigger_id","channel","version"),
	CONSTRAINT "message_templates_channel_check" CHECK ("message_templates"."channel" in ('sms', 'email')),
	CONSTRAINT "message_templates_status_check" CHECK ("message_templates"."status" in ('draft', 'approved', 'retired')),
	CONSTRAINT "message_templates_approved_check" CHECK ("message_templates"."status" <> 'approved' or ("message_templates"."approved_by" is not null and "message_templates"."approved_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "send_approvals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"queue_id" uuid NOT NULL,
	"kind" text DEFAULT 'tier4_send' NOT NULL,
	"state" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"payload_hash" text NOT NULL,
	"payload_sha256" text NOT NULL,
	"policy_version_id" text NOT NULL,
	"approved_by" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "send_approvals_kind_check" CHECK ("send_approvals"."kind" = 'tier4_send'),
	CONSTRAINT "send_approvals_state_check" CHECK ("send_approvals"."state" in ('approved', 'declined'))
);
--> statement-breakpoint
CREATE TABLE "announcements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"subject" text NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "appointment_types" (
	"appointment_id" uuid PRIMARY KEY NOT NULL,
	"type" text NOT NULL,
	"recorded_by" text NOT NULL,
	"recorded_at" timestamp with time zone NOT NULL,
	CONSTRAINT "appointment_types_type_check" CHECK ("appointment_types"."type" in ('estimate_visit', 'pickup', 'delivery', 'owner_call'))
);
--> statement-breakpoint
CREATE TABLE "complaints" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"contact_id" uuid NOT NULL,
	"job_id" uuid,
	"status" text DEFAULT 'open' NOT NULL,
	"opened_at" timestamp with time zone NOT NULL,
	"closed_at" timestamp with time zone,
	CONSTRAINT "complaints_status_check" CHECK ("complaints"."status" in ('open', 'closed')),
	CONSTRAINT "complaints_closed_check" CHECK (("complaints"."status" = 'closed') = ("complaints"."closed_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "contact_timezones" (
	"contact_id" uuid PRIMARY KEY NOT NULL,
	"timezone" text NOT NULL,
	"recorded_by" text NOT NULL,
	"recorded_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "job_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"job_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"recorded_by" text NOT NULL,
	CONSTRAINT "job_events_kind_check" CHECK ("job_events"."kind" in ('arrival', 'milestone', 'delay', 'note'))
);
--> statement-breakpoint
CREATE TABLE "jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"contact_id" uuid NOT NULL,
	"lead_id" uuid,
	"job_site_id" uuid,
	"service_id" text,
	"status" text DEFAULT 'scheduled' NOT NULL,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"completed_by" text,
	"next_phase_follow_up_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "jobs_status_check" CHECK ("jobs"."status" in ('scheduled', 'in_progress', 'completed', 'cancelled')),
	CONSTRAINT "jobs_completed_check" CHECK (("jobs"."status" = 'completed') = ("jobs"."completed_at" is not null and "jobs"."completed_by" is not null)),
	CONSTRAINT "jobs_completed_by_check" CHECK ("jobs"."completed_by" is null or "jobs"."completed_by" = 'owner')
);
--> statement-breakpoint
CREATE TABLE "offer_policies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"version" integer NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"amount_minor" integer,
	"currency" text,
	"approved_by" text,
	"approved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "offer_policies_version_key" UNIQUE("kind","version"),
	CONSTRAINT "offer_policies_kind_check" CHECK ("offer_policies"."kind" in ('referral_reward', 'repeat_customer')),
	CONSTRAINT "offer_policies_status_check" CHECK ("offer_policies"."status" in ('draft', 'active', 'retired')),
	CONSTRAINT "offer_policies_amount_check" CHECK (("offer_policies"."amount_minor" is null and "offer_policies"."currency" is null and "offer_policies"."kind" = 'referral_reward') or ("offer_policies"."amount_minor" is not null and "offer_policies"."amount_minor" > 0 and "offer_policies"."currency" is not null)),
	CONSTRAINT "offer_policies_active_check" CHECK ("offer_policies"."status" <> 'active' or ("offer_policies"."approved_by" is not null and "offer_policies"."approved_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "product_holds" (
	"product_request_id" uuid PRIMARY KEY NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"recorded_by" text NOT NULL,
	"recorded_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "quote_sent_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"lead_id" uuid,
	"product_request_id" uuid,
	"sent_at" timestamp with time zone NOT NULL,
	"channel" text NOT NULL,
	"amount_minor" integer,
	"currency" text,
	"recorded_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "quote_sent_events_subject_check" CHECK (("quote_sent_events"."lead_id" is null) <> ("quote_sent_events"."product_request_id" is null)),
	CONSTRAINT "quote_sent_events_channel_check" CHECK ("quote_sent_events"."channel" in ('sms', 'email', 'paper', 'in_person')),
	CONSTRAINT "quote_sent_events_amount_check" CHECK (("quote_sent_events"."amount_minor" is null and "quote_sent_events"."currency" is null) or ("quote_sent_events"."amount_minor" >= 0 and "quote_sent_events"."currency" is not null))
);
--> statement-breakpoint
ALTER TABLE "campaign_run_members" ADD CONSTRAINT "campaign_run_members_run_id_campaign_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."campaign_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campaign_run_members" ADD CONSTRAINT "campaign_run_members_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "campaign_runs" ADD CONSTRAINT "campaign_runs_announcement_id_announcements_id_fk" FOREIGN KEY ("announcement_id") REFERENCES "public"."announcements"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "follow_up_outbox" ADD CONSTRAINT "follow_up_outbox_queue_id_follow_up_queue_id_fk" FOREIGN KEY ("queue_id") REFERENCES "public"."follow_up_queue"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "follow_up_outbox" ADD CONSTRAINT "follow_up_outbox_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "follow_up_owner_events" ADD CONSTRAINT "follow_up_owner_events_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "follow_up_queue" ADD CONSTRAINT "follow_up_queue_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "follow_up_queue" ADD CONSTRAINT "follow_up_queue_run_id_campaign_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."campaign_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbound_messages" ADD CONSTRAINT "inbound_messages_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_consents" ADD CONSTRAINT "message_consents_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "send_approvals" ADD CONSTRAINT "send_approvals_queue_id_follow_up_queue_id_fk" FOREIGN KEY ("queue_id") REFERENCES "public"."follow_up_queue"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "appointment_types" ADD CONSTRAINT "appointment_types_appointment_id_appointments_id_fk" FOREIGN KEY ("appointment_id") REFERENCES "public"."appointments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "complaints" ADD CONSTRAINT "complaints_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "complaints" ADD CONSTRAINT "complaints_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contact_timezones" ADD CONSTRAINT "contact_timezones_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_events" ADD CONSTRAINT "job_events_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_lead_id_leads_id_fk" FOREIGN KEY ("lead_id") REFERENCES "public"."leads"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_job_site_id_job_sites_id_fk" FOREIGN KEY ("job_site_id") REFERENCES "public"."job_sites"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_holds" ADD CONSTRAINT "product_holds_product_request_id_product_requests_id_fk" FOREIGN KEY ("product_request_id") REFERENCES "public"."product_requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_sent_events" ADD CONSTRAINT "quote_sent_events_lead_id_leads_id_fk" FOREIGN KEY ("lead_id") REFERENCES "public"."leads"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quote_sent_events" ADD CONSTRAINT "quote_sent_events_product_request_id_product_requests_id_fk" FOREIGN KEY ("product_request_id") REFERENCES "public"."product_requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "follow_up_owner_events_contact_idx" ON "follow_up_owner_events" USING btree ("contact_id");--> statement-breakpoint
CREATE INDEX "follow_up_owner_events_source_idx" ON "follow_up_owner_events" USING btree ("source_id");--> statement-breakpoint
CREATE INDEX "follow_up_queue_due_idx" ON "follow_up_queue" USING btree ("state","due_at");--> statement-breakpoint
CREATE INDEX "follow_up_queue_contact_idx" ON "follow_up_queue" USING btree ("contact_ref");--> statement-breakpoint
CREATE INDEX "follow_up_queue_trigger_idx" ON "follow_up_queue" USING btree ("trigger_id","subject_id");--> statement-breakpoint
CREATE INDEX "inbound_messages_from_idx" ON "inbound_messages" USING btree ("from_normal");--> statement-breakpoint
CREATE INDEX "inbound_messages_contact_idx" ON "inbound_messages" USING btree ("contact_id");--> statement-breakpoint
CREATE INDEX "inbound_messages_received_idx" ON "inbound_messages" USING btree ("received_at");--> statement-breakpoint
CREATE INDEX "message_consents_contact_idx" ON "message_consents" USING btree ("contact_id");--> statement-breakpoint
CREATE INDEX "message_opt_outs_address_idx" ON "message_opt_outs" USING btree ("address");--> statement-breakpoint
CREATE UNIQUE INDEX "message_templates_one_approved_idx" ON "message_templates" USING btree ("trigger_id","channel") WHERE "message_templates"."status" = 'approved';--> statement-breakpoint
CREATE INDEX "send_approvals_queue_idx" ON "send_approvals" USING btree ("queue_id");--> statement-breakpoint
CREATE INDEX "complaints_contact_idx" ON "complaints" USING btree ("contact_id");--> statement-breakpoint
CREATE INDEX "job_events_job_idx" ON "job_events" USING btree ("job_id");--> statement-breakpoint
CREATE INDEX "job_events_at_idx" ON "job_events" USING btree ("at");--> statement-breakpoint
CREATE INDEX "jobs_contact_idx" ON "jobs" USING btree ("contact_id");--> statement-breakpoint
CREATE INDEX "jobs_status_completed_idx" ON "jobs" USING btree ("status","completed_at");--> statement-breakpoint
CREATE UNIQUE INDEX "offer_policies_one_active_idx" ON "offer_policies" USING btree ("kind") WHERE "offer_policies"."status" = 'active';--> statement-breakpoint
CREATE INDEX "quote_sent_events_lead_idx" ON "quote_sent_events" USING btree ("lead_id");--> statement-breakpoint
CREATE INDEX "quote_sent_events_request_idx" ON "quote_sent_events" USING btree ("product_request_id");--> statement-breakpoint
-- Hand-written (drizzle-kit cannot express it). Append-only records of the follow-up engine:
-- job events, quotes sent, opt-outs and the owner's follow-up events. Same function as
-- 0001, enabled ALWAYS as 0005 does for the audit tables. None holds free text; only
-- message_opt_outs holds an address, which is kept for good on purpose (spec E-04, E-18).
CREATE TRIGGER "job_events_append_only"
	BEFORE UPDATE OR DELETE ON "job_events"
	FOR EACH ROW EXECUTE FUNCTION "reject_append_only_change"();--> statement-breakpoint
CREATE TRIGGER "job_events_no_truncate"
	BEFORE TRUNCATE ON "job_events"
	FOR EACH STATEMENT EXECUTE FUNCTION "reject_append_only_change"();--> statement-breakpoint
CREATE TRIGGER "quote_sent_events_append_only"
	BEFORE UPDATE OR DELETE ON "quote_sent_events"
	FOR EACH ROW EXECUTE FUNCTION "reject_append_only_change"();--> statement-breakpoint
CREATE TRIGGER "quote_sent_events_no_truncate"
	BEFORE TRUNCATE ON "quote_sent_events"
	FOR EACH STATEMENT EXECUTE FUNCTION "reject_append_only_change"();--> statement-breakpoint
CREATE TRIGGER "message_opt_outs_append_only"
	BEFORE UPDATE OR DELETE ON "message_opt_outs"
	FOR EACH ROW EXECUTE FUNCTION "reject_append_only_change"();--> statement-breakpoint
CREATE TRIGGER "message_opt_outs_no_truncate"
	BEFORE TRUNCATE ON "message_opt_outs"
	FOR EACH STATEMENT EXECUTE FUNCTION "reject_append_only_change"();--> statement-breakpoint
CREATE TRIGGER "follow_up_owner_events_append_only"
	BEFORE UPDATE OR DELETE ON "follow_up_owner_events"
	FOR EACH ROW EXECUTE FUNCTION "reject_append_only_change"();--> statement-breakpoint
CREATE TRIGGER "follow_up_owner_events_no_truncate"
	BEFORE TRUNCATE ON "follow_up_owner_events"
	FOR EACH STATEMENT EXECUTE FUNCTION "reject_append_only_change"();--> statement-breakpoint
ALTER TABLE "public"."job_events" ENABLE ALWAYS TRIGGER "job_events_append_only";--> statement-breakpoint
ALTER TABLE "public"."job_events" ENABLE ALWAYS TRIGGER "job_events_no_truncate";--> statement-breakpoint
ALTER TABLE "public"."quote_sent_events" ENABLE ALWAYS TRIGGER "quote_sent_events_append_only";--> statement-breakpoint
ALTER TABLE "public"."quote_sent_events" ENABLE ALWAYS TRIGGER "quote_sent_events_no_truncate";--> statement-breakpoint
ALTER TABLE "public"."message_opt_outs" ENABLE ALWAYS TRIGGER "message_opt_outs_append_only";--> statement-breakpoint
ALTER TABLE "public"."message_opt_outs" ENABLE ALWAYS TRIGGER "message_opt_outs_no_truncate";--> statement-breakpoint
ALTER TABLE "public"."follow_up_owner_events" ENABLE ALWAYS TRIGGER "follow_up_owner_events_append_only";--> statement-breakpoint
ALTER TABLE "public"."follow_up_owner_events" ENABLE ALWAYS TRIGGER "follow_up_owner_events_no_truncate";
