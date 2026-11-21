import { parseHistory } from "./caps.js";
import {
	type ClaimSkipReason,
	STOP_CONFIRMATION_MAX_AGE_MS,
	STOP_CONFIRMATION_TEMPLATE_FIELD,
} from "./claim_contract.js";
import { INBOUND_TEXT_KINDS, listOf, snapshot } from "./claim_facts.js";
import { parseInstant, safeId, text } from "./read.js";
import { type EngineEvent, parseEvents, unusableIn } from "./stops.js";

/*
 * The one confirmation of a STOP (spec E-14, E-26; contract C11, as amended 2026-11-21 by
 * ruling 3). Split from claim.ts for size, and because the whole of it is a ruling that
 * the owner and counsel may still change: it can be rewritten or removed alone.
 *
 * The confirmation is no registry trigger, so decide() is not asked. A row of
 * STOP_CONFIRMATION_TRIGGER_ID whose candidate's subject names the inbound STOP it
 * answers is sent when, and only when, every check below passes. It is deliberately NOT
 * held by the opt-out it confirms, by consent, switches, caps or quiet hours. The
 * planner has already applied C1, C6 (the occurrence is STOP_CONFIRMATION_OCCURRENCE)
 * and C7, scoped the events (C3) and left the row's own in-flight and retried rows out
 * of history (C5). Pure; never throws.
 *
 * The checks, in order; the first that fails decides:
 *   invalid_input        the instant, events, history, message, business record, the
 *                        message's template id, required_facts (a list of fact names) or
 *                        facts (a record) cannot be read;
 *   contact_erased       the contact is erased;
 *   stop_not_found       exactly one event carries the subject id, and it is a definite
 *                        STOP from the candidate's address recorded at or before now;
 *   window_passed        the STOP is older than STOP_CONFIRMATION_MAX_AGE_MS, or now is
 *                        after the candidate's latest_at;
 *   address_unusable     the address has bounced;
 *   already_sent         a row with this key is sent, skipped or dead;
 *   confirmation_not_configured
 *                        business[STOP_CONFIRMATION_TEMPLATE_FIELD] is absent, not text or
 *                        empty (the planner raises the owner task);
 *   template_not_approved
 *                        the message's template id is not that one, exactly, or the
 *                        template is not approved;
 *   missing_fact         a required fact is absent, not text or blank;
 *   business_name_not_set
 *                        the business has no name (E-16).
 * Then, only when it could go: a candidate not yet due waits for its due time (not_due).
 */

/** E-03's fact names, as decide.ts reads them (FACT_NAME there). */
const FACT_NAME = /^[A-Za-z0-9_.-]{1,64}$/;

export interface StopConfirmationInput {
	/** The claim instant, normalised. */
	readonly now: string;
	/** The candidate's address, normalised. */
	readonly address: string;
	/** The candidate's subject id: the id of the STOP event it answers. */
	readonly subject_id: string;
	/** The candidate's due_at and latest_at, normalised (latest_at null when not given). */
	readonly due_at: string;
	readonly latest_at: string | null;
	/** The contact's erased_at as read (any value but null or undefined is an erasure). */
	readonly erased_at: unknown;
	readonly row_key: string;
	/** The contact's events (C3), addresses in normal form. */
	readonly events: readonly unknown[];
	/** History without the row's own in-flight and retried rows (C5). */
	readonly history: readonly unknown[];
	/** The candidate's message, already a plain-data copy. */
	readonly message: unknown;
	/** The business record as the planner read it. */
	readonly business: unknown;
}

export type StopConfirmationVerdict =
	| { readonly kind: "send" }
	| { readonly kind: "skip"; readonly reason: ClaimSkipReason }
	| { readonly kind: "wait"; readonly not_before: string };

const no = (reason: ClaimSkipReason): StopConfirmationVerdict => ({
	kind: "skip",
	reason,
});

/** A definite STOP in the person's own words or keyword: never an uncertain one, never the owner's console act. */
function isDefiniteStop(event: EngineEvent): boolean {
	return (
		event.kind === "stop_keyword" ||
		(INBOUND_TEXT_KINDS.has(event.kind) && event.is_stop)
	);
}

/** The one event that carries the id, when it is a definite STOP from this address, recorded by now. */
function stopFound(
	events: readonly EngineEvent[],
	id: string | undefined,
	address: string,
	now: number,
): EngineEvent | undefined {
	if (id === undefined) return undefined;
	const named = events.filter((event) => event.id === id);
	const [only] = named;
	return named.length === 1 &&
		only !== undefined &&
		isDefiniteStop(only) &&
		only.address === address &&
		only.at <= now
		? only
		: undefined;
}

/** The message's required facts as a list of fact names, and its facts; undefined when either cannot be read. */
function factsOf(
	message: Record<string, unknown>,
): { required: string[]; facts: Record<string, unknown> } | undefined {
	const required = listOf(message.required_facts);
	const facts = snapshot(message.facts);
	if (required === undefined || facts === undefined) return undefined;
	const names: string[] = [];
	for (const name of required) {
		if (typeof name !== "string" || !FACT_NAME.test(name)) return undefined;
		names.push(name);
	}
	return { required: names, facts };
}

/** E-03 as decide.ts reads it: a fact is present when it is non-blank text. */
function factPresent(facts: Record<string, unknown>, name: string): boolean {
	const value = facts[name];
	return typeof value === "string" && value.trim() !== "";
}

export function checkStopConfirmation(
	input: StopConfirmationInput,
): StopConfirmationVerdict {
	const now = parseInstant(input.now);
	const due = parseInstant(input.due_at);
	const latest =
		input.latest_at === null ? null : parseInstant(input.latest_at);
	const events = parseEvents(input.events);
	const history = parseHistory(input.history);
	const message = snapshot(input.message);
	const business = snapshot(input.business);
	if (
		now === undefined ||
		due === undefined ||
		latest === undefined ||
		events === undefined ||
		history === undefined ||
		message === undefined ||
		business === undefined
	)
		return no("invalid_input");
	const templateId = text(message.template_id);
	const facts = factsOf(message);
	if (templateId === undefined || facts === undefined)
		return no("invalid_input");

	if (
		(input.erased_at !== undefined && input.erased_at !== null) ||
		events.some((event) => event.kind === "contact_deleted")
	)
		return no("contact_erased");
	const stop = stopFound(events, safeId(input.subject_id), input.address, now);
	if (stop === undefined) return no("stop_not_found");
	if (now - stop.at > STOP_CONFIRMATION_MAX_AGE_MS) return no("window_passed");
	if (latest !== null && now > latest) return no("window_passed");
	if (unusableIn(input.address, events)) return no("address_unusable");
	/* One confirmation per STOP: a row with this key that is sent, skipped or dead. */
	if (history.some((row) => row.idempotency_key === input.row_key))
		return no("already_sent");

	const configured = text(business[STOP_CONFIRMATION_TEMPLATE_FIELD]);
	if (configured === undefined) return no("confirmation_not_configured");
	if (templateId !== configured || message.template_approved !== true)
		return no("template_not_approved");
	if (facts.required.some((name) => !factPresent(facts.facts, name)))
		return no("missing_fact");
	/* E-16: a message goes under the business's name or not at all. */
	if (typeof business.name !== "string" || business.name.trim() === "")
		return no("business_name_not_set");

	/* Everything allows it; one not yet due waits for its time (the engine's not_due). */
	if (due > now) return { kind: "wait", not_before: input.due_at };
	return { kind: "send" };
}
