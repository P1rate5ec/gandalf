ALTER TABLE "leads" ADD COLUMN "location_text" text;--> statement-breakpoint
ALTER TABLE "pending_actions" ADD COLUMN "payload_hash" text NOT NULL;