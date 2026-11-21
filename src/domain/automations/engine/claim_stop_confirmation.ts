import { parseHistory } from "./caps.js";
import type { ClaimSkipReason } from "./claim_contract.js";
import { snapshot } from "./claim_facts.js";
import { parseInstant, safeId, text } from "./read.js";
import { type EngineEvent, parseEvents, unusableIn } from "./stops.js";

/*
 * The one confirmation of a STOP (spec E-14, E-26; contract C11). Split from claim.ts
 * for size, and because the whole of it is a ruling that the owner and counsel may still
 * change: it can be rewritten or removed alone.
 *
 * The confirmation is no registry trigger, so decide() is not asked. A row of
 * STOP_CONFIRMATION_TRIGGER_ID whose candidate's subject names the inbound STOP it
 * answers is sent when, and only when, every check below passes. It is deliberately NOT
 * held by the opt-out it confirms, by consent, switches, caps or quiet hours. The
 * planner has already applied C1, C6 and C7, scoped the events (C3) and left the row's
 * own in-flight rows out of history (C5). Pure; never throws.
 */

const INBOUND_TEXT_KINDS: ReadonlySet<string> = new Set([
	"inbound_message",
	"reply",
	"inbound_contact",
]);

export interface StopConfirmationInput {
	/** The claim instant, normalised. */
	readonly now: string;
	/** The candidate's address, normalised. */
	readonly address: string;
	/** The candidate's subject id: the id of the STOP event it answers. */
	readonly subject_id: string;
	/** The contact's erased_at as read (any value but null or undefined is an erasure). */
	readonly erased_at: unknown;
	readonly row_key: string;
	/** The contact's events (C3), addresses in normal form. */
	readonly events: readonly unknown[];
	/** History without the row's own in-flight rows (C5). */
	readonly history: readonly unknown[];
	/** The candidate's message, already a plain-data copy. */
	readonly message: unknown;
	/** The business record as the planner read it. */
	readonly business: unknown;
}

export type StopConfirmationVerdict =
	| { ok: true }
	| { ok: false; reason: ClaimSkipReason };

const no = (reason: ClaimSkipReason): StopConfirmationVerdict => ({
	ok: false,
	reason,
});

/** A definite STOP in the person's own words or keyword: never an uncertain one, never the owner's console act. */
function isDefiniteStop(event: EngineEvent): boolean {
	return (
		event.kind === "stop_keyword" ||
		(INBOUND_TEXT_KINDS.has(event.kind) && event.is_stop)
	);
}

/** Exactly one event carries the id, and it is a definite STOP from this address, recorded by now. */
function stopFound(
	events: readonly EngineEvent[],
	id: string | undefined,
	address: string,
	now: number,
): boolean {
	if (id === undefined) return false;
	const named = events.filter((event) => event.id === id);
	const [only] = named;
	return (
		named.length === 1 &&
		only !== undefined &&
		isDefiniteStop(only) &&
		only.address === address &&
		only.at <= now
	);
}

export function checkStopConfirmation(
	input: StopConfirmationInput,
): StopConfirmationVerdict {
	const now = parseInstant(input.now);
	const events = parseEvents(input.events);
	const history = parseHistory(input.history);
	const message = snapshot(input.message);
	const business = snapshot(input.business);
	if (
		now === undefined ||
		events === undefined ||
		history === undefined ||
		message === undefined ||
		business === undefined ||
		text(message.template_id) === undefined
	)
		return no("invalid_input");

	if (
		(input.erased_at !== undefined && input.erased_at !== null) ||
		events.some((event) => event.kind === "contact_deleted")
	)
		return no("contact_erased");
	if (!stopFound(events, safeId(input.subject_id), input.address, now))
		return no("stop_not_found");
	if (unusableIn(input.address, events)) return no("address_unusable");
	/* One confirmation per STOP: a row with this key that is no longer in flight. */
	if (history.some((row) => row.idempotency_key === input.row_key))
		return no("already_sent");
	if (message.template_approved !== true) return no("template_not_approved");
	/* E-16: a message goes under the business's name or not at all. */
	if (typeof business.name !== "string" || business.name.trim() === "")
		return no("business_name_not_set");
	return { ok: true };
}
