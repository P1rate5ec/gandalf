CREATE TABLE "blocked_numbers" (
	"id" uuid PRIMARY KEY NOT NULL,
	"phone_e164" text NOT NULL,
	"call_id" uuid,
	"blocked_at" timestamp with time zone NOT NULL,
	"unblocked_at" timestamp with time zone,
	CONSTRAINT "blocked_numbers_phone_check" CHECK ("blocked_numbers"."phone_e164" ~ '^\+[1-9][0-9]{6,14}$')
);
--> statement-breakpoint
ALTER TABLE "calls" ADD COLUMN "spam_reason" text;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN "source" text;--> statement-breakpoint
CREATE UNIQUE INDEX "blocked_numbers_live_key" ON "blocked_numbers" USING btree ("phone_e164") WHERE "blocked_numbers"."unblocked_at" is null;--> statement-breakpoint
ALTER TABLE "calls" ADD CONSTRAINT "calls_spam_reason_check" CHECK ("calls"."spam_reason" is null or "calls"."spam_reason" in ('blocked_number', 'repeat_caller', 'spam_phrase'));--> statement-breakpoint
ALTER TABLE "leads" ADD CONSTRAINT "leads_source_check" CHECK ("leads"."source" is null or "leads"."source" in ('phone', 'website', 'email', 'website_form', 'homestars', 'angi', 'yelp', 'thumbtack', 'houzz', 'google_lsa'));