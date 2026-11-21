import {
	contactNormalForms,
	type ReadEvent,
	readEvent,
	scopeEvents,
} from "./claim_attribution.js";
import { readHistory } from "./claim_history.js";
import { normaliseListAddress } from "./claim_normalise.js";
import { listOf, type Snapshot, snapshot } from "./claim_read.js";
import { parseInstant } from "./read.js";
import { parseEvents, uncertainIn } from "./stops.js";

/*
 * How the claim-time planner reads the untrusted facts of a claim and builds the lists
 * it hands to the engine (spec E-21, E-22, E-24, E-25; contract C2 to C5, C14). Split
 * from claim.ts for size; the events' classes are claim_attribution.ts's, the history's
 * reduction claim_history.ts's. Pure; nothing here throws.
 */

/** Records of a list with their addresses in normal form; anything else as it is. */
export function withNormalAddresses(value: unknown): unknown {
	const items = listOf(value);
	if (items === undefined) return value;
	return items.map((item) => {
		const fields = snapshot(item);
		if (fields === undefined) return item;
		if (typeof fields.address === "string")
			fields.address = normaliseListAddress(fields.address);
		return fields;
	});
}

/** The business record with the owner's alert addresses in normal form; else as it is. */
export function readBusiness(value: unknown): unknown {
	const fields = snapshot(value);
	if (fields === undefined) return value;
	const addresses = listOf(fields.owner_alert_addresses);
	if (addresses !== undefined)
		fields.owner_alert_addresses = addresses.map((address) =>
			typeof address === "string" ? normaliseListAddress(address) : address,
		);
	return fields;
}

export interface EngineLists {
	readonly events: unknown[];
	/** C5 and C14: what the engine is handed. */
	readonly history: readonly unknown[];
	/** C5 alone: what the STOP confirmation reads (C11). */
	readonly own_history: readonly unknown[];
	/** Per event of `events`: an over-long inbound text (always false for the owner alert). */
	readonly over_long: readonly boolean[];
	/** A customer's event that is a plain object but could not be copied (CLM-12). */
	readonly unreadable: boolean;
	/**
	 * C3 (b): the standing unattributed events' task ids (null where an id is no task
	 * id), in order. Always empty for the owner alert, which no such event holds.
	 */
	readonly unattributed: readonly (string | null)[];
}

const itemsOf = (events: readonly ReadEvent[]): unknown[] =>
	events.map((event) => event.item);

/**
 * C3, C5, C14: a customer trigger's events, scoped to the contact across all of its
 * addresses, and its history. undefined when contact_addresses, events or history is
 * absent or not a list (facts_incomplete: nothing is guessed to be empty).
 */
export function customerLists(
	facts: Snapshot,
	contactId: string,
	address: string,
	rowKey: string,
): EngineLists | undefined {
	const forms = contactNormalForms(facts.contact_addresses, address);
	const items = listOf(facts.events);
	const history = readHistory(facts.history, rowKey);
	if (forms === undefined || items === undefined || history === undefined)
		return undefined;
	const scoped = scopeEvents(items, contactId, forms);
	return {
		events: itemsOf(scoped.events),
		history: history.engine,
		own_history: history.rows,
		over_long: scoped.events.map((event) => event.over_long),
		unreadable: scoped.unreadable,
		unattributed: scoped.unattributed,
	};
}

/**
 * C4, C5, C14: the owner alert's events and history, every one of them (the engine picks
 * its own). undefined when either is absent, null or not a list: it is never passed on
 * and never replaced by an empty one.
 */
export function ownerAlertLists(
	facts: Snapshot,
	rowKey: string,
): EngineLists | undefined {
	const items = listOf(facts.events);
	const history = readHistory(facts.history, rowKey);
	if (items === undefined || history === undefined) return undefined;
	return {
		events: itemsOf(items.map(readEvent)),
		history: history.engine,
		own_history: history.rows,
		over_long: items.map(() => false),
		/* The engine passes over what it cannot read for the alert (ruling N3). */
		unreadable: false,
		unattributed: [],
	};
}

/**
 * C2: whether an over-long inbound text among the contact's events holds the contact. It
 * is asked of the engine's own rule for an uncertain STOP (stops.ts uncertainIn), with
 * exactly the over-long texts standing as uncertain STOPs: so it is lifted as that hold
 * is, by a later opt-in for the message's address or by the owner clearing the message
 * by name. Events the engine cannot read hold (the engine refuses them itself).
 */
export function heldByLongText(lists: EngineLists, now: string): boolean {
	if (!lists.over_long.includes(true)) return false;
	const events = parseEvents(lists.events);
	const at = parseInstant(now);
	if (events === undefined || at === undefined) return true;
	return uncertainIn(
		events.map((event, index) => ({
			...event,
			is_uncertain: lists.over_long[index] === true,
		})),
		at,
	);
}
