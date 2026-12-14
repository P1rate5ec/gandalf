CREATE TABLE "estimate_answer_outcomes" (
	"answer_id" uuid PRIMARY KEY NOT NULL,
	"outcome" text NOT NULL,
	"detail" text,
	"settled_at" timestamp with time zone NOT NULL,
	"seen_at" timestamp with time zone,
	CONSTRAINT "estimate_answer_outcomes_outcome_check" CHECK ("estimate_answer_outcomes"."outcome" in ('applied', 'stale', 'question'))
);
--> statement-breakpoint
CREATE TABLE "estimate_answers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"estimate_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"version_hash" text NOT NULL,
	"kind" text NOT NULL,
	"signer_name" text,
	"question" text,
	"address_hash" text NOT NULL,
	"answered_at" timestamp with time zone NOT NULL,
	CONSTRAINT "estimate_answers_kind_check" CHECK ("estimate_answers"."kind" in ('accepted', 'question')),
	CONSTRAINT "estimate_answers_words_check" CHECK (("estimate_answers"."kind" = 'accepted') = ("estimate_answers"."signer_name" is not null) and ("estimate_answers"."kind" = 'question') = ("estimate_answers"."question" is not null)),
	CONSTRAINT "estimate_answers_hash_check" CHECK ("estimate_answers"."version_hash" ~ '^[0-9a-f]{64}$' and "estimate_answers"."address_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "estimate_answers_version_check" CHECK ("estimate_answers"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "estimate_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"title" text NOT NULL,
	"terms" text,
	"lines" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "estimate_templates_name_check" CHECK (char_length("estimate_templates"."name") between 1 and 80),
	CONSTRAINT "estimate_templates_lines_check" CHECK (jsonb_typeof("estimate_templates"."lines") = 'array' and jsonb_array_length("estimate_templates"."lines") between 1 and 60)
);
--> statement-breakpoint
ALTER TABLE "estimate_versions" ADD COLUMN "terms" text;--> statement-breakpoint
ALTER TABLE "estimates" ADD COLUMN "terms" text;--> statement-breakpoint
ALTER TABLE "estimate_answer_outcomes" ADD CONSTRAINT "estimate_answer_outcomes_answer_id_estimate_answers_id_fk" FOREIGN KEY ("answer_id") REFERENCES "public"."estimate_answers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "estimate_answers" ADD CONSTRAINT "estimate_answers_estimate_id_estimates_id_fk" FOREIGN KEY ("estimate_id") REFERENCES "public"."estimates"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "estimate_answers_accepted_key" ON "estimate_answers" USING btree ("estimate_id","version") WHERE "estimate_answers"."kind" = 'accepted';--> statement-breakpoint
CREATE INDEX "estimate_answers_estimate_idx" ON "estimate_answers" USING btree ("estimate_id","answered_at");--> statement-breakpoint
CREATE UNIQUE INDEX "estimate_templates_name_key" ON "estimate_templates" USING btree (lower("name")) WHERE "estimate_templates"."archived_at" is null;