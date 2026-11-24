ALTER TABLE "appointments" ADD COLUMN "visit_number" text;--> statement-breakpoint
CREATE UNIQUE INDEX "appointments_visit_number_live_key" ON "appointments" USING btree ("visit_number") WHERE "appointments"."status" = 'booked';--> statement-breakpoint
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_visit_number_check" CHECK ("appointments"."visit_number" ~ '^[1-9][0-9]{7}$');