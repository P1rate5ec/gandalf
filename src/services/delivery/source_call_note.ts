import {
	and,
	asc,
	eq,
	gte,
	inArray,
	isNull,
	lte,
	or,
	sql,
} from "drizzle-orm";
import { calls, carrierDeliveries } from "../../db/schema.js";
import { noteText } from "../../domain/call_note/note.js";
import { type DeliveryFacts, judge } from "../../domain/delivery/judge.js";
import { buildCallNote } from "../call_note.js";
import type { ServiceDeps } from "../deps.js";
import { isErasedCall } from "../erased_call.js";
import type { FollowUpContext } from "../follow_ups/context.js";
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
 * refuses those too).
 */

/** A list of what is texted, so that a provider nobody thought of is not. */
export const CALL_NOTE_PROVIDERS = ["twilio"] as const;
export const CALL_NOTE_WAIT_MS = 60_000;

const DAY_MS = 24 * 3_600_000;
const NOTE = "call_note:";

export const callNoteKey = (call_id: string): string => `${NOTE}${call_id}`;

const before = (now: Date, ms: number): Date => new Date(now.getTime() - ms);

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
	return rows.map((row) => candidate(row.id, callNoteKey(row.id)));
}

type Wanted = DeliveryFacts["wanted"];

async function noteWanted(
	{ deps, now }: FollowUpContext,
	call: { readonly id: string; readonly endedAt: Date | null },
): Promise<Wanted> {
	if (call.endedAt === null || call.endedAt > before(now, CALL_NOTE_WAIT_MS))
		return { hold: "too_soon" };
	if (await isErasedCall(deps.db, call.id)) return { block: "erased" };
	return true;
}

/** Judged under the ledger's lock (ledger.ts, `begin`); its words are read only if it would go. */
export async function loadCallNote(
	ctx: FollowUpContext,
	settings: DeliverySettings,
	{ source_id, key }: Candidate,
): Promise<Loaded | undefined> {
	const { deps } = ctx;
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
	if (call === undefined || key !== callNoteKey(source_id)) return undefined;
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
		wanted: await noteWanted(ctx, call),
		opted_out: "no",
		consent: true,
		quiet: null,
		sent_today: 0,
		sent_today_to_address: 0,
		complained: false,
		daily_cap: 0,
		daily_cap_per_recipient: 0,
		// The owner's own choice, by name, in the settings.
		exempt: { opt_out: true, consent: true, quiet: true, caps: true },
	};
	const loaded = {
		// So that an erasure closes a note waiting to be tried again.
		contact_id: call.contactId,
		channel: "sms" as const,
		address: address ?? "",
		facts,
	};
	if (judge(facts).kind !== "send") return { ...loaded, body: "" };
	const note = await buildCallNote(deps, call.id);
	const body = note === undefined ? null : noteText(note);
	return body === null ? undefined : { ...loaded, body };
}
