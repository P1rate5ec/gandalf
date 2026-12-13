CREATE TABLE "connection_busy" (
	"id" uuid PRIMARY KEY NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"synced_at" timestamp with time zone NOT NULL,
	CONSTRAINT "connection_busy_order_check" CHECK ("connection_busy"."ends_at" > "connection_busy"."starts_at")
);
--> statement-breakpoint
CREATE TABLE "connection_drafts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"connection" text NOT NULL,
	"kind" text NOT NULL,
	"state" text DEFAULT 'waiting' NOT NULL,
	"source_key" text NOT NULL,
	"title" text NOT NULL,
	"payload" text NOT NULL,
	"payload_sha256" text NOT NULL,
	"target" jsonb NOT NULL,
	"amount_minor" bigint,
	"currency" text,
	"created_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"decided_at" timestamp with time zone,
	"result_ref" text,
	"result_note" text,
	CONSTRAINT "connection_drafts_source_key" UNIQUE("source_key"),
	CONSTRAINT "connection_drafts_connection_check" CHECK ("connection_drafts"."connection" in ('gmail', 'calendar', 'quickbooks')),
	CONSTRAINT "connection_drafts_kind_check" CHECK ("connection_drafts"."kind" in ('gmail_reply', 'invoice_reminder', 'calendar_visit')),
	CONSTRAINT "connection_drafts_state_check" CHECK ("connection_drafts"."state" in ('waiting', 'done', 'declined', 'failed', 'withdrawn')),
	CONSTRAINT "connection_drafts_sha_check" CHECK ("connection_drafts"."payload_sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "connection_drafts_money_check" CHECK (("connection_drafts"."amount_minor" is null) = ("connection_drafts"."currency" is null))
);
--> statement-breakpoint
CREATE TABLE "connection_invoices" (
	"id" uuid PRIMARY KEY NOT NULL,
	"external_id" text NOT NULL,
	"number" text,
	"customer_name" text,
	"customer_email" text,
	"total_minor" bigint NOT NULL,
	"balance_minor" bigint NOT NULL,
	"currency" text NOT NULL,
	"due_on" date,
	"seen_at" timestamp with time zone NOT NULL,
	CONSTRAINT "connection_invoices_external_key" UNIQUE("external_id"),
	CONSTRAINT "connection_invoices_currency_check" CHECK ("connection_invoices"."currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "connection_invoices_amounts_check" CHECK ("connection_invoices"."balance_minor" > 0 and "connection_invoices"."total_minor" >= 0)
);
--> statement-breakpoint
CREATE TABLE "connection_seen" (
	"id" uuid PRIMARY KEY NOT NULL,
	"connection" text NOT NULL,
	"external_id" text NOT NULL,
	"seen_at" timestamp with time zone NOT NULL,
	CONSTRAINT "connection_seen_key" UNIQUE("connection","external_id"),
	CONSTRAINT "connection_seen_connection_check" CHECK ("connection_seen"."connection" in ('gmail', 'calendar', 'quickbooks'))
);
--> statement-breakpoint
CREATE TABLE "connections" (
	"name" text PRIMARY KEY NOT NULL,
	"state" text NOT NULL,
	"switched_on" boolean DEFAULT false NOT NULL,
	"account" text,
	"granted_scopes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"uses" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"settings" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"connected_at" timestamp with time zone NOT NULL,
	"disconnected_at" timestamp with time zone,
	"last_sync_at" timestamp with time zone,
	"last_sync_outcome" text,
	"last_sync_note" text,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "connections_name_check" CHECK ("connections"."name" in ('gmail', 'calendar', 'quickbooks')),
	CONSTRAINT "connections_state_check" CHECK ("connections"."state" in ('connected', 'needs_reconnect', 'disconnected')),
	CONSTRAINT "connections_on_check" CHECK (not "connections"."switched_on" or "connections"."state" = 'connected'),
	CONSTRAINT "connections_outcome_check" CHECK ("connections"."last_sync_outcome" is null or "connections"."last_sync_outcome" in ('ok', 'failed'))
);
--> statement-breakpoint
CREATE INDEX "connection_busy_range_idx" ON "connection_busy" USING btree ("starts_at","ends_at");--> statement-breakpoint
CREATE INDEX "connection_drafts_state_idx" ON "connection_drafts" USING btree ("state","created_at");