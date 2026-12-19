CREATE TABLE "invoice_pay_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"invoice_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"session_id" text NOT NULL,
	"url" text NOT NULL,
	"amount_minor" integer NOT NULL,
	"currency" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"message_id" uuid,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"settled_at" timestamp with time zone,
	"payment_id" uuid,
	"seen_at" timestamp with time zone,
	CONSTRAINT "invoice_pay_links_session_key" UNIQUE("provider","session_id"),
	CONSTRAINT "invoice_pay_links_amount_check" CHECK ("invoice_pay_links"."amount_minor" > 0),
	CONSTRAINT "invoice_pay_links_currency_check" CHECK ("invoice_pay_links"."currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "invoice_pay_links_status_check" CHECK ("invoice_pay_links"."status" in ('open', 'paid', 'unapplied', 'cancelled', 'expired')),
	CONSTRAINT "invoice_pay_links_url_check" CHECK ("invoice_pay_links"."url" like 'https://%'),
	CONSTRAINT "invoice_pay_links_payment_check" CHECK (("invoice_pay_links"."payment_id" is not null) = ("invoice_pay_links"."status" = 'paid'))
);
--> statement-breakpoint
CREATE TABLE "payment_event_outcomes" (
	"event_id" uuid PRIMARY KEY NOT NULL,
	"outcome" text NOT NULL,
	"reason" text,
	"link_id" uuid,
	"settled_at" timestamp with time zone NOT NULL,
	CONSTRAINT "payment_event_outcomes_outcome_check" CHECK ("payment_event_outcomes"."outcome" in ('applied', 'unapplied', 'lapsed', 'unmatched'))
);
--> statement-breakpoint
CREATE TABLE "payment_provider_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider" text NOT NULL,
	"event_id" text NOT NULL,
	"kind" text NOT NULL,
	"session_id" text NOT NULL,
	"reference" uuid,
	"amount_minor" integer,
	"currency" text,
	"received_at" timestamp with time zone NOT NULL,
	CONSTRAINT "payment_provider_events_event_key" UNIQUE("provider","event_id"),
	CONSTRAINT "payment_provider_events_kind_check" CHECK ("payment_provider_events"."kind" in ('checkout_paid', 'checkout_expired')),
	CONSTRAINT "payment_provider_events_ids_check" CHECK ("payment_provider_events"."provider" ~ '^[a-z]{2,20}$' and "payment_provider_events"."event_id" ~ '^[A-Za-z0-9_]{4,200}$' and "payment_provider_events"."session_id" ~ '^[A-Za-z0-9_]{4,200}$'),
	CONSTRAINT "payment_provider_events_amount_check" CHECK ("payment_provider_events"."amount_minor" is null or "payment_provider_events"."amount_minor" >= 0),
	CONSTRAINT "payment_provider_events_currency_check" CHECK ("payment_provider_events"."currency" is null or "payment_provider_events"."currency" ~ '^[A-Z]{3}$')
);
--> statement-breakpoint
ALTER TABLE "payments" DROP CONSTRAINT "payments_method_check";--> statement-breakpoint
ALTER TABLE "payments" DROP CONSTRAINT "payments_recorded_by_check";--> statement-breakpoint
ALTER TABLE "invoice_pay_links" ADD CONSTRAINT "invoice_pay_links_invoice_id_invoices_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "public"."invoices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_pay_links" ADD CONSTRAINT "invoice_pay_links_message_id_outbound_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."outbound_messages"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_pay_links" ADD CONSTRAINT "invoice_pay_links_payment_id_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_event_outcomes" ADD CONSTRAINT "payment_event_outcomes_event_id_payment_provider_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."payment_provider_events"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_event_outcomes" ADD CONSTRAINT "payment_event_outcomes_link_id_invoice_pay_links_id_fk" FOREIGN KEY ("link_id") REFERENCES "public"."invoice_pay_links"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "invoice_pay_links_open_key" ON "invoice_pay_links" USING btree ("invoice_id") WHERE "invoice_pay_links"."status" = 'open';--> statement-breakpoint
CREATE INDEX "invoice_pay_links_invoice_idx" ON "invoice_pay_links" USING btree ("invoice_id","created_at");--> statement-breakpoint
CREATE INDEX "payment_provider_events_received_idx" ON "payment_provider_events" USING btree ("received_at");--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_method_check" CHECK ("payments"."method" in ('cash', 'cheque', 'e_transfer', 'bank_transfer', 'other', 'card_online'));--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_recorded_by_check" CHECK ("payments"."recorded_by" in ('owner', 'payment_provider') and ("payments"."recorded_by" = 'payment_provider') = ("payments"."method" = 'card_online'));