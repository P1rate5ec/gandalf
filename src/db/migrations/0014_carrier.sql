CREATE TABLE "carrier_deliveries" (
	"id" uuid PRIMARY KEY NOT NULL,
	"source" text NOT NULL,
	"source_id" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"recipient_kind" text NOT NULL,
	"contact_id" uuid,
	"channel" text NOT NULL,
	"to_address" text NOT NULL,
	"state" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"lease_owner" text,
	"leased_until" timestamp with time zone,
	"not_before" timestamp with time zone,
	"provider" text,
	"provider_message_id" text,
	"error_code" text,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "carrier_deliveries_idempotency_key_key" UNIQUE("idempotency_key"),
	CONSTRAINT "carrier_deliveries_provider_key" UNIQUE("provider","provider_message_id"),
	CONSTRAINT "carrier_deliveries_source_check" CHECK ("carrier_deliveries"."source" in ('outbound_message', 'follow_up', 'owner_alert', 'text_reply')),
	CONSTRAINT "carrier_deliveries_state_check" CHECK ("carrier_deliveries"."state" in ('sending', 'retry', 'sent', 'delivered', 'undelivered', 'failed', 'unknown', 'blocked')),
	CONSTRAINT "carrier_deliveries_channel_check" CHECK ("carrier_deliveries"."channel" in ('sms', 'whatsapp', 'email')),
	CONSTRAINT "carrier_deliveries_recipient_check" CHECK ("carrier_deliveries"."recipient_kind" in ('customer', 'owner')),
	CONSTRAINT "carrier_deliveries_lease_check" CHECK ("carrier_deliveries"."state" <> 'sending' or ("carrier_deliveries"."leased_until" is not null and "carrier_deliveries"."lease_owner" is not null)),
	CONSTRAINT "carrier_deliveries_retry_check" CHECK (("carrier_deliveries"."state" = 'retry') = ("carrier_deliveries"."not_before" is not null)),
	CONSTRAINT "carrier_deliveries_attempts_check" CHECK ("carrier_deliveries"."attempts" >= 0)
);
--> statement-breakpoint
CREATE TABLE "outbound_approvals" (
	"message_id" uuid PRIMARY KEY NOT NULL,
	"approved_by" text NOT NULL,
	"approved_at" timestamp with time zone NOT NULL,
	"content_sha256" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "carrier_deliveries" ADD CONSTRAINT "carrier_deliveries_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbound_approvals" ADD CONSTRAINT "outbound_approvals_message_id_outbound_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."outbound_messages"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "carrier_deliveries_source_idx" ON "carrier_deliveries" USING btree ("source","source_id");--> statement-breakpoint
CREATE INDEX "carrier_deliveries_state_idx" ON "carrier_deliveries" USING btree ("state");--> statement-breakpoint
CREATE INDEX "carrier_deliveries_address_idx" ON "carrier_deliveries" USING btree ("to_address","created_at");--> statement-breakpoint
CREATE INDEX "carrier_deliveries_created_idx" ON "carrier_deliveries" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "carrier_deliveries_contact_idx" ON "carrier_deliveries" USING btree ("contact_id");--> statement-breakpoint
-- BEGIN CUSTOM SQL (lane carrier): keep this block when the file is generated again.
-- A row that may have been sent, or is settled, is never sent again: only a row that certainly
-- was not sent (retry) goes back to sending, and only a row being sent can become a retry.
CREATE FUNCTION carrier_deliveries_no_resend() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	IF NEW.state = 'sending' AND OLD.state <> 'retry' THEN
		RAISE EXCEPTION 'carrier_deliveries: % is never sent again', OLD.state;
	END IF;
	IF NEW.state = 'retry' AND OLD.state NOT IN ('sending', 'retry') THEN
		RAISE EXCEPTION 'carrier_deliveries: % is never tried again', OLD.state;
	END IF;
	RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER carrier_deliveries_no_resend BEFORE UPDATE ON carrier_deliveries
	FOR EACH ROW WHEN (NEW.state IS DISTINCT FROM OLD.state) EXECUTE FUNCTION carrier_deliveries_no_resend();--> statement-breakpoint
ALTER TABLE carrier_deliveries ENABLE ALWAYS TRIGGER carrier_deliveries_no_resend;
-- END CUSTOM SQL (lane carrier)
