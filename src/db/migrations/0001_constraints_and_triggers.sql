-- Hand-written parts that drizzle-kit cannot express.

-- 1. No double booking: booked appointments for one resource may not overlap in
--    [starts_at, ends_at). Needs btree_gist for the text equality operator.
--    (PGlite ships btree_gist as a loadable extension; client.ts loads it.)
CREATE EXTENSION IF NOT EXISTS btree_gist;
--> statement-breakpoint
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_no_overlap"
	EXCLUDE USING gist (
		"resource_id" WITH =,
		tstzrange("starts_at", "ends_at", '[)') WITH &&
	) WHERE ("status" = 'booked');
--> statement-breakpoint

-- 2. Append-only tables: audit_events and negotiation_events.
CREATE FUNCTION "reject_append_only_change"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
	RAISE EXCEPTION '% is append-only: % is not allowed', TG_TABLE_NAME, TG_OP
		USING ERRCODE = 'restrict_violation';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "audit_events_append_only"
	BEFORE UPDATE OR DELETE ON "audit_events"
	FOR EACH ROW EXECUTE FUNCTION "reject_append_only_change"();
--> statement-breakpoint
CREATE TRIGGER "audit_events_no_truncate"
	BEFORE TRUNCATE ON "audit_events"
	FOR EACH STATEMENT EXECUTE FUNCTION "reject_append_only_change"();
--> statement-breakpoint
CREATE TRIGGER "negotiation_events_append_only"
	BEFORE UPDATE OR DELETE ON "negotiation_events"
	FOR EACH ROW EXECUTE FUNCTION "reject_append_only_change"();
--> statement-breakpoint
CREATE TRIGGER "negotiation_events_no_truncate"
	BEFORE TRUNCATE ON "negotiation_events"
	FOR EACH STATEMENT EXECUTE FUNCTION "reject_append_only_change"();
