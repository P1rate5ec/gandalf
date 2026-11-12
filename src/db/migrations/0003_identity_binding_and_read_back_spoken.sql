CREATE TYPE "public"."phone_ownership" AS ENUM('caller_id', 'stated');--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "phone_ownership" "phone_ownership";--> statement-breakpoint
ALTER TABLE "pending_actions" ADD COLUMN "read_back_spoken_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "pending_actions" ADD COLUMN "read_back_turn_id" uuid;--> statement-breakpoint
-- Hand-written. Identity binding (C-1, H-1): a number already stored has unknown
-- provenance, so it is treated as merely stated (never an identity) until a call
-- from that line confirms it again. Fail closed: application code also treats a NULL
-- ownership as 'stated'.
UPDATE "contacts" SET "phone_ownership" = 'stated' WHERE "phone_e164" IS NOT NULL AND "phone_ownership" IS NULL;
--> statement-breakpoint
-- Audit trail (T-14, security M-4). UPDATE, DELETE and TRUNCATE on audit_events and
-- negotiation_events are refused by the triggers of 0001. Those triggers only bind
-- ordinary DML: the table OWNER (and any superuser) can still ALTER TABLE ... DISABLE
-- TRIGGER or DROP TRIGGER. In production the application must therefore connect as a
-- NON-owner role holding only INSERT and SELECT on these two tables, without
-- ownership, TRIGGER privilege or superuser; migrations run as a separate owner role.
-- PGlite (tests) runs as superuser, so this separation is NOT proven by the test suite.
COMMENT ON TABLE "audit_events" IS 'Append-only. Runtime role must not own this table (see migration 0003).';
--> statement-breakpoint
COMMENT ON TABLE "negotiation_events" IS 'Append-only. Runtime role must not own this table (see migration 0003).';
