CREATE TABLE "calendar_feeds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"token_hash" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	CONSTRAINT "calendar_feeds_token_hash_key" UNIQUE("token_hash"),
	CONSTRAINT "calendar_feeds_token_hash_check" CHECK ("calendar_feeds"."token_hash" ~ '^[a-f0-9]{64}$')
);
--> statement-breakpoint
CREATE TABLE "lead_photos" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"lead_id" uuid NOT NULL,
	"file_name" text NOT NULL,
	"media_type" text NOT NULL,
	"bytes" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lead_photos_file_name_key" UNIQUE("file_name"),
	CONSTRAINT "lead_photos_file_name_check" CHECK ("lead_photos"."file_name" ~ '^[a-f0-9]{48}[.](jpg|png|webp)$'),
	CONSTRAINT "lead_photos_media_type_check" CHECK ("lead_photos"."media_type" in ('image/jpeg', 'image/png', 'image/webp')),
	CONSTRAINT "lead_photos_bytes_check" CHECK ("lead_photos"."bytes" > 0)
);
--> statement-breakpoint
CREATE TABLE "web_inquiries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"call_id" uuid NOT NULL,
	"lead_id" uuid,
	"contact_id" uuid,
	"received_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "web_inquiries_call_id_key" UNIQUE("call_id"),
	CONSTRAINT "web_inquiries_kind_check" CHECK ("web_inquiries"."kind" in ('estimate', 'booking', 'booking_request', 'change_request'))
);
--> statement-breakpoint
ALTER TABLE "lead_photos" ADD CONSTRAINT "lead_photos_lead_id_leads_id_fk" FOREIGN KEY ("lead_id") REFERENCES "public"."leads"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "web_inquiries" ADD CONSTRAINT "web_inquiries_call_id_calls_id_fk" FOREIGN KEY ("call_id") REFERENCES "public"."calls"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "web_inquiries" ADD CONSTRAINT "web_inquiries_lead_id_leads_id_fk" FOREIGN KEY ("lead_id") REFERENCES "public"."leads"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "web_inquiries" ADD CONSTRAINT "web_inquiries_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "lead_photos_lead_idx" ON "lead_photos" USING btree ("lead_id");--> statement-breakpoint
CREATE INDEX "web_inquiries_received_idx" ON "web_inquiries" USING btree ("received_at");