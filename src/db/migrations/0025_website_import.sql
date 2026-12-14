CREATE TABLE "website_imports" (
	"id" uuid PRIMARY KEY NOT NULL,
	"address" text NOT NULL,
	"state" text NOT NULL,
	"outcome" text,
	"pages_json" jsonb NOT NULL,
	"facts" integer NOT NULL,
	"used_model" boolean NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone NOT NULL,
	CONSTRAINT "website_imports_state_check" CHECK ("website_imports"."state" in ('done', 'failed')),
	CONSTRAINT "website_imports_outcome_check" CHECK ("website_imports"."outcome" is null or "website_imports"."outcome" ~ '^[a-z_]{1,40}$'),
	CONSTRAINT "website_imports_address_check" CHECK (char_length("website_imports"."address") between 9 and 300 and "website_imports"."address" like 'https://%'),
	CONSTRAINT "website_imports_facts_check" CHECK ("website_imports"."facts" >= 0)
);
--> statement-breakpoint
ALTER TABLE "fact_proposals" DROP CONSTRAINT "fact_proposals_source_check";--> statement-breakpoint
ALTER TABLE "fact_proposals" ADD COLUMN "source_url" text;--> statement-breakpoint
ALTER TABLE "fact_proposals" ADD COLUMN "import_id" uuid;--> statement-breakpoint
CREATE INDEX "website_imports_started_idx" ON "website_imports" USING btree ("started_at");--> statement-breakpoint
ALTER TABLE "fact_proposals" ADD CONSTRAINT "fact_proposals_import_id_website_imports_id_fk" FOREIGN KEY ("import_id") REFERENCES "public"."website_imports"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fact_proposals" ADD CONSTRAINT "fact_proposals_website_check" CHECK (("fact_proposals"."source" = 'website') = ("fact_proposals"."source_url" is not null and "fact_proposals"."import_id" is not null));--> statement-breakpoint
ALTER TABLE "fact_proposals" ADD CONSTRAINT "fact_proposals_source_check" CHECK ("fact_proposals"."source" in ('onboarding', 'assistant', 'inspection_ui', 'website'));