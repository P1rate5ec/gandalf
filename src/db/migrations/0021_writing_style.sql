CREATE TABLE "writing_style_observations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"source" text NOT NULL,
	"features" jsonb NOT NULL,
	"removed" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"added" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "writing_style_observations_source_check" CHECK ("writing_style_observations"."source" in ('approved', 'edited', 'sample'))
);
--> statement-breakpoint
CREATE TABLE "writing_style_settings" (
	"id" smallint PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"overrides" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "writing_style_settings_one_row" CHECK ("writing_style_settings"."id" = 1)
);
--> statement-breakpoint
CREATE INDEX "writing_style_observations_created_idx" ON "writing_style_observations" USING btree ("created_at");