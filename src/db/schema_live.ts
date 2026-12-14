import { sql } from "drizzle-orm";
import {
	check,
	index,
	pgTable,
	text,
	timestamp,
	uniqueIndex,
	uuid,
} from "drizzle-orm/pg-core";
import { calls } from "./schema.js";

/*
 * The owner's word into a live call or chat (migration 0026, lane livecalls, D-165). The one
 * narrow channel between the two worlds (invariant 1): the owner's side writes a request row,
 * the receptionist's brain reads it at the call's next turn and writes what became of it. Nothing
 * in the public code imports owner code to do so: both sides read these tables.
 *
 * - live_call_requests: written only by the owner's processes. Not in the runtime role's write
 *   list (src/db/runtime_role.ts), so the public role can read a request and never make one: a
 *   compromised brain cannot forge the owner's line. `text` only for `say`, at most 300 characters.
 * - live_call_request_outcomes: written by the brain, one row per request: said, refused (with a
 *   code) or the call ended first. Codes only, never words.
 *
 * Exported again from schema.ts.
 */

const ts = (name: string) => timestamp(name, { withTimezone: true });

export const LIVE_REQUEST_KINDS = [
	/** A line the receptionist says (voice) or posts (chat), after the same speech checks. */
	"say",
	/** "I'll call them back now": the receptionist wraps up politely and ends the call. */
	"wrap_up",
	/** Web chat only: the owner answers from now on; the assistant stays quiet. */
	"take_over",
	/** Web chat only: the assistant answers again. */
	"hand_back",
] as const;
export type LiveRequestKind = (typeof LIVE_REQUEST_KINDS)[number];

export const LIVE_REQUEST_VIA = ["owner_phone", "inspection_ui"] as const;
export type LiveRequestVia = (typeof LIVE_REQUEST_VIA)[number];

export const LIVE_REQUEST_OUTCOMES = [
	"said",
	"refused",
	/** The call or chat ended before the request was reached. */
	"ended_first",
] as const;
export type LiveRequestOutcome = (typeof LIVE_REQUEST_OUTCOMES)[number];

/** The longest line the owner may send into a live call. */
export const LIVE_LINE_MAX_CHARS = 300;

const oneOf = (values: readonly string[]) =>
	sql.raw(values.map((value) => `'${value}'`).join(", "));

export const liveCallRequests = pgTable(
	"live_call_requests",
	{
		id: uuid("id").primaryKey(),
		callId: uuid("call_id")
			.notNull()
			.references(() => calls.id),
		kind: text("kind").$type<LiveRequestKind>().notNull(),
		/** The owner's line, for `say` only. Purged and erased with the call's transcript. */
		text: text("text"),
		requestedVia: text("requested_via").$type<LiveRequestVia>().notNull(),
		createdAt: ts("created_at").notNull(),
	},
	(t) => [
		check(
			"live_call_requests_kind_check",
			sql`${t.kind} in (${oneOf(LIVE_REQUEST_KINDS)})`,
		),
		check(
			"live_call_requests_via_check",
			sql`${t.requestedVia} in (${oneOf(LIVE_REQUEST_VIA)})`,
		),
		check(
			"live_call_requests_text_check",
			sql`(${t.kind} = 'say') = (${t.text} is not null) and (${t.text} is null or char_length(${t.text}) <= ${sql.raw(String(LIVE_LINE_MAX_CHARS))})`,
		),
		index("live_call_requests_call_idx").on(t.callId, t.createdAt),
		// One wrap-up per call: a second "I'll call them back" changes nothing.
		uniqueIndex("live_call_requests_one_wrap_up_idx")
			.on(t.callId)
			.where(sql`${t.kind} = 'wrap_up'`),
	],
);

export const liveCallRequestOutcomes = pgTable(
	"live_call_request_outcomes",
	{
		requestId: uuid("request_id")
			.primaryKey()
			.references(() => liveCallRequests.id),
		callId: uuid("call_id")
			.notNull()
			.references(() => calls.id),
		outcome: text("outcome").$type<LiveRequestOutcome>().notNull(),
		/** A fixed code (`holds_card`, `unconfirmed_figure`, `not_chat`, ...), never words. */
		reason: text("reason"),
		at: ts("at").notNull(),
	},
	(t) => [
		check(
			"live_call_request_outcomes_outcome_check",
			sql`${t.outcome} in (${oneOf(LIVE_REQUEST_OUTCOMES)})`,
		),
		check(
			"live_call_request_outcomes_reason_check",
			sql`${t.reason} is null or ${t.reason} ~ '^[a-z_]{1,40}$'`,
		),
		index("live_call_request_outcomes_call_idx").on(t.callId),
	],
);
