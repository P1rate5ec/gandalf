CREATE TABLE "live_call_request_outcomes" (
	"request_id" uuid PRIMARY KEY NOT NULL,
	"call_id" uuid NOT NULL,
	"outcome" text NOT NULL,
	"reason" text,
	"at" timestamp with time zone NOT NULL,
	CONSTRAINT "live_call_request_outcomes_outcome_check" CHECK ("live_call_request_outcomes"."outcome" in ('said', 'refused', 'ended_first')),
	CONSTRAINT "live_call_request_outcomes_reason_check" CHECK ("live_call_request_outcomes"."reason" is null or "live_call_request_outcomes"."reason" ~ '^[a-z_]{1,40}$')
);
--> statement-breakpoint
CREATE TABLE "live_call_requests" (
	"id" uuid PRIMARY KEY NOT NULL,
	"call_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"text" text,
	"requested_via" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "live_call_requests_kind_check" CHECK ("live_call_requests"."kind" in ('say', 'wrap_up', 'take_over', 'hand_back')),
	CONSTRAINT "live_call_requests_via_check" CHECK ("live_call_requests"."requested_via" in ('owner_phone', 'inspection_ui')),
	CONSTRAINT "live_call_requests_text_check" CHECK (("live_call_requests"."kind" = 'say') = ("live_call_requests"."text" is not null) and ("live_call_requests"."text" is null or char_length("live_call_requests"."text") <= 300))
);
--> statement-breakpoint
ALTER TABLE "live_call_request_outcomes" ADD CONSTRAINT "live_call_request_outcomes_request_id_live_call_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."live_call_requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "live_call_request_outcomes" ADD CONSTRAINT "live_call_request_outcomes_call_id_calls_id_fk" FOREIGN KEY ("call_id") REFERENCES "public"."calls"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "live_call_requests" ADD CONSTRAINT "live_call_requests_call_id_calls_id_fk" FOREIGN KEY ("call_id") REFERENCES "public"."calls"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "live_call_request_outcomes_call_idx" ON "live_call_request_outcomes" USING btree ("call_id");--> statement-breakpoint
CREATE INDEX "live_call_requests_call_idx" ON "live_call_requests" USING btree ("call_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "live_call_requests_one_wrap_up_idx" ON "live_call_requests" USING btree ("call_id") WHERE "live_call_requests"."kind" = 'wrap_up';