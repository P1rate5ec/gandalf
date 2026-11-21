import {
	MAX_INBOUND_TEXT_CHARS,
	OWN_ROW_IN_FLIGHT_STATUSES,
	OWN_ROW_RETRY_STATUSES,
} from "./claim_contract.js";
import {
	boundInboundText,
	listAddressForm,
	normaliseListAddress,
} from "./claim_normalise.js";
import { field, isRecord, parseInstant, readList } from "./read.js";
import { parseEvents, uncertainIn } from "./stops.js";

/*
 * How the claim-time planner reads the untrusted facts of a claim and builds the lists
 * it hands to the engine (spec E-21, E-22, E-24, E-25; contract C2 to C5). Split from
 * claim.ts for size. Pure; nothing here throws.
 *
 * Every record the planner looks into is first copied (`snapshot`): each own data
 * property is read once, an accessor or a proxy trap is never called twice, and what the
 * planner checked is the very object the engine is then handed. A record that cannot be
 * copied is handed on as it is, untouched, for the engine's own strict reading to refuse
 * (or, for the owner alert, to pass over where the engine never reads it).
 */

/** A copy the planner owns: own data properties only, no prototype. */
export type Snapshot = Record<string, unknown>;

/** Kinds whose text is the contact's own words (stops.ts reads the same three). */
export const INBOUND_TEXT_KINDS: ReadonlySet<string> = new Set([
	"inbound_message",
	"reply",
	"inbound_contact",
]);
/** C5: the claimed key's own rows that are left out of history (in flight, or retried). */
const OWN_ROWS_LEFT_OUT: ReadonlySet<string> = new Set([
	...OWN_ROW_IN_FLIGHT_STATUSES,
	...OWN_ROW_RETRY_STATUSES,
]);

/** The own data value at `key`; undefined when absent or unreadable. For required parts only. */
export function lenientField(record: object, key: string): unknown {
	try {
		return field(record, key);
	} catch {
		return undefined;
	}
}

/**
 * A copy of a plain object's own data properties (those that are not enumerable too: the
 * engine's reads see them, so the copy must); undefined when it is not a plain object or
 * cannot be read.
 */
export function snapshot(value: unknown): Snapshot | undefined {
	if (!isRecord(value)) return undefined;
	try {
		const copy: Snapshot = Object.create(null);
		for (const key of Object.getOwnPropertyNames(value))
			copy[key] = field(value, key);
		return copy;
	} catch {
		return undefined;
	}
}

/** The items of a real list; undefined when it is not one or cannot be read. */
export function listOf(value: unknown): unknown[] | undefined {
	try {
		return readList(value);
	} catch {
		return undefined;
	}
}

interface ReadEvent {
	/** What the engine is handed: the normalised copy, or the item itself when it is no readable record. */
	readonly item: unknown;
	readonly fields: Snapshot | undefined;
	/** A plain object that could not be copied (an accessor or a trap): never judged raw (CLM-12). */
	readonly unreadable: boolean;
	/** Whether the event's address is text with a normal form (C2's rule). */
	readonly normal_address: boolean;
	/** An inbound kind whose text was longer than the bound before the cut (C2). */
	readonly over_long: boolean;
}

function readEvent(item: unknown): ReadEvent {
	const fields = snapshot(item);
	if (fields === undefined)
		return {
			item,
			fields,
			unreadable: isRecord(item),
			normal_address: false,
			over_long: false,
		};
	let normal_address = false;
	if (typeof fields.address === "string") {
		const form = listAddressForm(fields.address);
		fields.address = form.address;
		normal_address = form.normal;
	}
	let over_long = false;
	const text = fields.text;
	if (typeof text === "string" && text.length > MAX_INBOUND_TEXT_CHARS) {
		/* Decided from the length alone: nothing beyond the bound is read. */
		over_long =
			typeof fields.kind === "string" && INBOUND_TEXT_KINDS.has(fields.kind);
		fields.text = boundInboundText(text);
	}
	return {
		item: fields,
		fields,
		unreadable: false,
		normal_address,
		over_long,
	};
}

/** An event "names a contact" when its contact_id is non-empty text (C3). */
const namesContact = (value: unknown): boolean =>
	typeof value === "string" && value !== "";

/**
 * C3 (amended 2026-11-21): the event reaches the engine UNLESS it is shown to be another
 * contact's. Kept: (a) it names this contact; (b) its address, in normal form, is one of
 * the contact's; (c) it names no contact and its address is absent, not text, empty or
 * has no normal form (an opt-out that cannot be attributed holds everyone it could
 * belong to); (d) it is no readable record (the engine refuses what it cannot read).
 * Left out: it names another contact and (b) does not hold, or it names no contact and
 * its address has a normal form that is none of the contact's.
 */
function isContacts(
	event: ReadEvent,
	contactId: string,
	addresses: ReadonlySet<string>,
): boolean {
	const fields = event.fields;
	if (fields === undefined) return true;
	if (fields.contact_id === contactId) return true;
	const address = fields.address;
	if (typeof address === "string" && addresses.has(address)) return true;
	if (namesContact(fields.contact_id)) return false;
	return !event.normal_address;
}

/**
 * The contact's addresses in normal form, the candidate's own included. undefined when
 * the list is absent, not a list, or holds an item without an address: it is never read
 * as "no other addresses".
 */
function contactAddresses(
	value: unknown,
	own: string,
): Set<string> | undefined {
	const items = listOf(value);
	if (items === undefined) return undefined;
	const addresses = new Set<string>([own]);
	for (const item of items) {
		const address = snapshot(item)?.address;
		if (typeof address !== "string" || address === "") return undefined;
		/* One with no normal form stays as given: it matches only that very text (C3). */
		addresses.add(normaliseListAddress(address));
	}
	return addresses;
}

/**
 * C5: history with addresses in normal form and without the claimed row's own rows that
 * are in flight or delivered nothing (failed, cancelled: retried). A row with that key in
 * any other state (sent, skipped, dead) stays and blocks. undefined when the list is
 * absent or not a list.
 */
function readHistory(value: unknown, rowKey: string): unknown[] | undefined {
	const items = listOf(value);
	if (items === undefined) return undefined;
	const rows: unknown[] = [];
	for (const item of items) {
		const fields = snapshot(item);
		if (fields === undefined) {
			rows.push(item);
			continue;
		}
		if (
			fields.idempotency_key === rowKey &&
			typeof fields.status === "string" &&
			OWN_ROWS_LEFT_OUT.has(fields.status)
		)
			continue;
		if (typeof fields.address === "string")
			fields.address = normaliseListAddress(fields.address);
		rows.push(fields);
	}
	return rows;
}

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
	readonly history: unknown[];
	/** Per event of `events`: an over-long inbound text (always false for the owner alert). */
	readonly over_long: readonly boolean[];
	/** A customer's event that is a plain object but could not be copied (CLM-12). */
	readonly unreadable: boolean;
}

/**
 * C3, C5: a customer trigger's events, scoped to the contact across all of its
 * addresses, and its history. undefined when contact_addresses, events or history is
 * absent or not a list (facts_incomplete: nothing is guessed to be empty).
 */
export function customerLists(
	facts: Snapshot,
	contactId: string,
	address: string,
	rowKey: string,
): EngineLists | undefined {
	const addresses = contactAddresses(facts.contact_addresses, address);
	const items = listOf(facts.events);
	const history = readHistory(facts.history, rowKey);
	if (addresses === undefined || items === undefined || history === undefined)
		return undefined;
	const read = items.map(readEvent);
	const scoped = read.filter((event) =>
		isContacts(event, contactId, addresses),
	);
	return {
		events: scoped.map((event) => event.item),
		history,
		over_long: scoped.map((event) => event.over_long),
		unreadable: read.some((event) => event.unreadable),
	};
}

/**
 * C4, C5: the owner alert's events and history, every one of them (the engine picks its
 * own). undefined when either is absent, null or not a list: it is never passed on and
 * never replaced by an empty one.
 */
export function ownerAlertLists(
	facts: Snapshot,
	rowKey: string,
): EngineLists | undefined {
	const items = listOf(facts.events);
	const history = readHistory(facts.history, rowKey);
	if (items === undefined || history === undefined) return undefined;
	return {
		events: items.map((item) => readEvent(item).item),
		history,
		over_long: items.map(() => false),
		/* The engine passes over what it cannot read for the alert (ruling N3). */
		unreadable: false,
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
