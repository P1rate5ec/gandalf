CREATE TABLE "business_review_replies" (
	"id" uuid PRIMARY KEY NOT NULL,
	"review_id" uuid NOT NULL,
	"state" text DEFAULT 'waiting' NOT NULL,
	"comment" text NOT NULL,
	"comment_sha256" text NOT NULL,
	"written_by" text NOT NULL,
	"styled" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"decided_at" timestamp with time zone,
	"posted_at" timestamp with time zone,
	"result_note" text,
	CONSTRAINT "business_review_replies_state_check" CHECK ("business_review_replies"."state" in ('waiting', 'posted', 'declined', 'failed', 'withdrawn')),
	CONSTRAINT "business_review_replies_author_check" CHECK ("business_review_replies"."written_by" in ('code', 'owner')),
	CONSTRAINT "business_review_replies_sha_check" CHECK ("business_review_replies"."comment_sha256" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "business_review_replies_length_check" CHECK (octet_length("business_review_replies"."comment") between 1 and 4096),
	CONSTRAINT "business_review_replies_posted_check" CHECK (("business_review_replies"."state" = 'posted') = ("business_review_replies"."posted_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "business_reviews" (
	"id" uuid PRIMARY KEY NOT NULL,
	"external_name" text NOT NULL,
	"location" text NOT NULL,
	"reviewer" text,
	"rating" integer,
	"comment" text,
	"written_at" timestamp with time zone NOT NULL,
	"changed_at" timestamp with time zone NOT NULL,
	"reply_comment" text,
	"reply_at" timestamp with time zone,
	"reply_state" text,
	"first_seen_at" timestamp with time zone NOT NULL,
	"seen_at" timestamp with time zone NOT NULL,
	"alert_closed_at" timestamp with time zone,
	CONSTRAINT "business_reviews_rating_check" CHECK ("business_reviews"."rating" is null or "business_reviews"."rating" between 1 and 5),
	CONSTRAINT "business_reviews_reply_state_check" CHECK ("business_reviews"."reply_state" is null or "business_reviews"."reply_state" in ('PENDING', 'APPROVED', 'REJECTED'))
);
--> statement-breakpoint
CREATE TABLE "weekly_brief_settings" (
	"id" integer PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"weekday" integer NOT NULL,
	"at" text NOT NULL,
	"timezone" text NOT NULL,
	"next_run_at" timestamp with time zone,
	"last_sent_at" timestamp with time zone,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "weekly_brief_settings_one_check" CHECK ("weekly_brief_settings"."id" = 1),
	CONSTRAINT "weekly_brief_settings_weekday_check" CHECK ("weekly_brief_settings"."weekday" between 0 and 6),
	CONSTRAINT "weekly_brief_settings_at_check" CHECK ("weekly_brief_settings"."at" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
	CONSTRAINT "weekly_brief_settings_next_check" CHECK ("weekly_brief_settings"."enabled" = ("weekly_brief_settings"."next_run_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "connection_drafts" DROP CONSTRAINT "connection_drafts_connection_check";--> statement-breakpoint
ALTER TABLE "connection_seen" DROP CONSTRAINT "connection_seen_connection_check";--> statement-breakpoint
ALTER TABLE "connections" DROP CONSTRAINT "connections_name_check";--> statement-breakpoint
ALTER TABLE "business_review_replies" ADD CONSTRAINT "business_review_replies_review_id_business_reviews_id_fk" FOREIGN KEY ("review_id") REFERENCES "public"."business_reviews"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "business_review_replies_one_waiting" ON "business_review_replies" USING btree ("review_id") WHERE "business_review_replies"."state" = 'waiting';--> statement-breakpoint
CREATE INDEX "business_review_replies_state_idx" ON "business_review_replies" USING btree ("state","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "business_reviews_external_key" ON "business_reviews" USING btree ("external_name");--> statement-breakpoint
CREATE INDEX "business_reviews_written_idx" ON "business_reviews" USING btree ("written_at");--> statement-breakpoint
ALTER TABLE "connection_drafts" ADD CONSTRAINT "connection_drafts_connection_check" CHECK ("connection_drafts"."connection" in ('gmail', 'calendar', 'quickbooks', 'google_business'));--> statement-breakpoint
ALTER TABLE "connection_seen" ADD CONSTRAINT "connection_seen_connection_check" CHECK ("connection_seen"."connection" in ('gmail', 'calendar', 'quickbooks', 'google_business'));--> statement-breakpoint
ALTER TABLE "connections" ADD CONSTRAINT "connections_name_check" CHECK ("connections"."name" in ('gmail', 'calendar', 'quickbooks', 'google_business'));