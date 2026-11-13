CREATE INDEX "calls_started_at_idx" ON "calls" USING btree ("started_at");--> statement-breakpoint
CREATE INDEX "calls_from_e164_started_at_idx" ON "calls" USING btree ("from_e164","started_at");--> statement-breakpoint
ALTER TABLE "public"."audit_events" ENABLE ALWAYS TRIGGER "audit_events_append_only";--> statement-breakpoint
ALTER TABLE "public"."audit_events" ENABLE ALWAYS TRIGGER "audit_events_no_truncate";--> statement-breakpoint
ALTER TABLE "public"."negotiation_events" ENABLE ALWAYS TRIGGER "negotiation_events_append_only";--> statement-breakpoint
ALTER TABLE "public"."negotiation_events" ENABLE ALWAYS TRIGGER "negotiation_events_no_truncate";
