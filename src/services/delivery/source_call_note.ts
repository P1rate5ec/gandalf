import {
	and,
	asc,
	eq,
	gt,
	gte,
	inArray,
	isNull,
	like,
	lte,
	ne,
	notExists,
	or,
	sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { calls, carrierDeliveries } from "../../db/schema.js";
import { noteText } from "../../domain/call_note/note.js";
import { type DeliveryFacts, judge } from "../../domain/delivery/judge.js";
import { buildCallNote } from "../call_note.js";
import type { ServiceDeps } from "../deps.js";
import { isErasedCall } from "../erased_call.js";
import type { FollowUpContext } from "../follow_ups/context.js";
import { COUNTED } from "./people.js";
import {
	type Candidate,
	type DeliverySettings,
	floorOf,
	type Loaded,
} from "./settings.js";
import { MAX_CANDIDATES } from "./source_outbound.js";

/*
 * F-01: the note of each ended phone call, as one text message to the owner's first number. Off
 * unless its switch is on; never to a customer, the second person or by WhatsApp (the database
 * refuses those too). Fifty in any 24 hours, counted under the ledger's lock; a call over that is
 * closed for ever, and one line in those hours says that more came in.
 */

/** A list of what is texted, so that a provider nobody thought of is not. */
export const CALL_NOTE_PROVIDERS = ["twilio"] as const;
export const CALL_NOTE_WAIT_MS = 60_000;
export const CALL_NOTE_DAILY_CAP = 50;
export const MORE_CALLS = "More calls came in. Open the app.";

const DAY_MS = 24 * 3_600_000;
const NOTE = "call_note:";
const MORE = "call_note_more:";
const CAP = "call_note_cap";

export const callNoteKey = (call_id: string): string => `${NOTE}${call_id}`;
export const moreKey = (call_id: string): string => `${MORE}${call_id}`;

const before = (now: Date, ms: number): Date => new Date(now.getTime() - ms);

/** A row of a note, or of a line, by its key. `_` is any one character to LIKE: escaped. */
const keyed = (prefix: string) =>
	and(
		eq(carrierDeliveries.source, "call_note"),
		like(carrierDeliveries.idempotencyKey, `${prefix.replaceAll("_", "\\_")}%`),
	);

const candidate = (source_id: string, key: string): Candidate => ({
	source: "call_note",
	source_id,
	key,
	recipient_kind: "owner",
});

export async function callNoteCandidates(
	deps: ServiceDeps,
	settings: DeliverySettings,
	now: Date,
): Promise<Candidate[]> {
	const { since } = settings;
	const floor = floorOf(settings, now);
	if (
		!settings.call_notes ||
		settings.alert.first === undefined ||
		since === undefined ||
		floor === undefined
	)
		return [];
	const rows = await deps.db
		.select({ id: calls.id })
		.from(calls)
		.leftJoin(
			carrierDeliveries,
			eq(
				carrierDeliveries.idempotencyKey,
				sql`${NOTE}::text || ${calls.id}::text`,
			),
		)
		.where(
			and(
				inArray(calls.provider, [...CALL_NOTE_PROVIDERS]),
				eq(calls.isSimulated, false),
				eq(calls.isSeeded, false),
				lte(calls.endedAt, before(now, CALL_NOTE_WAIT_MS)),
				gte(calls.endedAt, floor),
				// Its birth, not only its end (FL-105); and a call cannot last a day, which an
				// import closed now would have (and the index on this column serves).
				gte(calls.startedAt, since),
				gte(calls.startedAt, before(floor, DAY_MS)),
				or(
					isNull(carrierDeliveries.id),
					and(
						eq(carrierDeliveries.state, "retry"),
						lte(carrierDeliveries.notBefore, now),
					),
				),
			),
		)
		.orderBy(asc(calls.endedAt), asc(calls.id))
		.limit(MAX_CANDIDATES);
	return [
		...rows.map((row) => candidate(row.id, callNoteKey(row.id))),
		...(await moreCandidates(deps, floor, now)),
	];
}

/** From the ledger and not from memory, so that a process killed after a block still says it. */
async function moreCandidates(
	deps: ServiceDeps,
	floor: Date,
	now: Date,
): Promise<Candidate[]> {
	const day = before(now, DAY_MS);
	const [due] = await deps.db
		.select({ id: carrierDeliveries.sourceId })
		.from(carrierDeliveries)
		.where(
			and(
				keyed(MORE),
				eq(carrierDeliveries.state, "retry"),
				lte(carrierDeliveries.notBefore, now),
				gt(carrierDeliveries.createdAt, day),
				gte(carrierDeliveries.createdAt, floor),
			),
		)
		.orderBy(asc(carrierDeliveries.createdAt))
		.limit(1);
	if (due !== undefined) return [candidate(due.id, moreKey(due.id))];
	if (await alreadySaid(deps, now)) return [];
	const line = alias(carrierDeliveries, "line");
	const [first] = await deps.db
		.select({ id: carrierDeliveries.sourceId })
		.from(carrierDeliveries)
		.where(
			and(
				keyed(NOTE),
				eq(carrierDeliveries.state, "blocked"),
				eq(carrierDeliveries.errorCode, CAP),
				gt(carrierDeliveries.updatedAt, day),
				gte(carrierDeliveries.updatedAt, floor),
				notExists(
					deps.db
						.select({ id: line.id })
						.from(line)
						.where(
							eq(
								line.idempotencyKey,
								sql`${MORE}::text || ${carrierDeliveries.sourceId}`,
							),
						),
				),
			),
		)
		.orderBy(asc(carrierDeliveries.updatedAt), asc(carrierDeliveries.id))
		.limit(1);
	return first === undefined ? [] : [candidate(first.id, moreKey(first.id))];
}

/** A line in the last 24 hours, however it ended; this key left out. */
async function alreadySaid(
	deps: ServiceDeps,
	now: Date,
	key = "",
): Promise<boolean> {
	const [one] = await deps.db
		.select({ id: carrierDeliveries.id })
		.from(carrierDeliveries)
		.where(
			and(
				keyed(MORE),
				ne(carrierDeliveries.idempotencyKey, key),
				gt(carrierDeliveries.createdAt, before(now, DAY_MS)),
			),
		)
		.limit(1);
	return one !== undefined;
}

/** Notes that went, or may have, in the last 24 hours; this key left out. */
async function capIsFull(
	deps: ServiceDeps,
	now: Date,
	key: string,
): Promise<boolean> {
	const [row] = await deps.db
		.select({ total: sql<number>`count(*)::int` })
		.from(carrierDeliveries)
		.where(
			and(
				keyed(NOTE),
				ne(carrierDeliveries.idempotencyKey, key),
				inArray(carrierDeliveries.state, [...COUNTED]),
				gt(carrierDeliveries.updatedAt, before(now, DAY_MS)),
			),
		);
	// Compared so that a count that is not a number is a full cap.
	return !((row?.total ?? Number.NaN) < CALL_NOTE_DAILY_CAP);
}

type Wanted = DeliveryFacts["wanted"];

async function noteWanted(
	{ deps, now }: FollowUpContext,
	call: { readonly id: string; readonly endedAt: Date | null },
	key: string,
): Promise<Wanted> {
	if (call.endedAt === null || call.endedAt > before(now, CALL_NOTE_WAIT_MS))
		return { hold: "too_soon" };
	if (await isErasedCall(deps.db, call.id)) return { block: "erased" };
	return (await capIsFull(deps, now, key)) ? { block: CAP } : true;
}

/** Judged under the ledger's lock (ledger.ts, `begin`); its words are read only if it would go. */
export async function loadCallNote(
	ctx: FollowUpContext,
	settings: DeliverySettings,
	{ source_id, key }: Candidate,
): Promise<Loaded | undefined> {
	const { deps, now } = ctx;
	const [call] = await deps.db
		.select({
			id: calls.id,
			provider: calls.provider,
			contactId: calls.contactId,
			endedAt: calls.endedAt,
			isSimulated: calls.isSimulated,
			isSeeded: calls.isSeeded,
		})
		.from(calls)
		.where(eq(calls.id, source_id));
	const isLine = key === moreKey(source_id);
	if (call === undefined || (!isLine && key !== callNoteKey(source_id)))
		return undefined;
	const wanted: Wanted = isLine
		? (await alreadySaid(deps, now, key))
			? { hold: "already_said" }
			: true
		: await noteWanted(ctx, call, key);
	const address = settings.alert.first ?? null;
	const facts: DeliveryFacts = {
		switch_on: settings.call_notes,
		channel_configured: settings.channels.has("sms"),
		address,
		allow_list: settings.allow_list,
		simulated:
			call.isSimulated ||
			call.isSeeded ||
			!CALL_NOTE_PROVIDERS.some((provider) => provider === call.provider),
		wanted,
		opted_out: "no",
		consent: true,
		quiet: null,
		sent_today: 0,
		sent_today_to_address: 0,
		complained: false,
		daily_cap: 0,
		daily_cap_per_recipient: 0,
		// The owner's own choice, by name, in the settings; the note has a cap of its own.
		exempt: { opt_out: true, consent: true, quiet: true, caps: true },
	};
	const loaded = {
		// So that an erasure closes a note waiting to be tried again. The line is about nobody.
		contact_id: isLine ? null : call.contactId,
		channel: "sms" as const,
		address: address ?? "",
		facts,
	};
	if (isLine) return { ...loaded, body: MORE_CALLS };
	if (judge(facts).kind !== "send") return { ...loaded, body: "" };
	const note = await buildCallNote(deps, call.id);
	const body = note === undefined ? null : noteText(note);
	return body === null ? undefined : { ...loaded, body };
}
