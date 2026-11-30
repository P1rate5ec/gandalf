import {
	DEFINITE_OPT_OUT_KINDS,
	INBOUND_TEXT_EVENT_KINDS,
	MAX_INBOUND_TEXT_CHARS,
} from "./claim_contract.js";
import { taskId } from "./claim_effects.js";
import { boundInboundText, listAddressForm } from "./claim_normalise.js";
import { listOf, type Snapshot, snapshot } from "./claim_read.js";
import { isRecord, safeId } from "./read.js";
import { inboundReading } from "./stops.js";

/*
 * Whose events are whose (spec E-24, E-25; contract C2 and C3 as amended 2026-11-21 by
 * review round 3, rulings 1, 2 and 4). Split from claim_facts.ts for size. Pure; nothing
 * here throws, and nothing beyond MAX_INBOUND_TEXT_CHARS of a text is ever read.
 *
 * For a customer trigger every event that is a readable record is of exactly one class:
 *   attributed    it names this contact, or its address has a normal form that is one of
 *                 the contact's normal forms: it reaches the engine;
 *   another's     its address has a normal form that is none of the contact's (and it does
 *                 not name this contact): left out;
 *   unattributed  every other: it never reaches the engine. It is kept only when it is
 *                 opt-out-relevant and not an opt_in, and it stands until the owner clears
 *                 it by its id; a standing one holds what the engine would let go
 *                 (claim.ts), with one owner task per event.
 * An item that is no readable record reaches the engine, which refuses it.
 */

const DEFINITE: ReadonlySet<string> = new Set(DEFINITE_OPT_OUT_KINDS);
export const INBOUND_TEXT_KINDS: ReadonlySet<string> = new Set(
	INBOUND_TEXT_EVENT_KINDS,
);

export interface ReadEvent {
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

/** One event, copied, its address in normal form where it has one and its text cut (C2). */
export function readEvent(item: unknown): ReadEvent {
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

/**
 * The contact's normal forms: the candidate's address and every listed address that HAS a
 * normal form (a listed address with none is none of them: ruling 4). undefined when the
 * list is absent, not a list, or holds an item without an address: it is never read as
 * "no other addresses".
 */
export function contactNormalForms(
	value: unknown,
	own: string,
): Set<string> | undefined {
	const items = listOf(value);
	if (items === undefined) return undefined;
	const forms = new Set<string>([own]);
	for (const item of items) {
		const address = snapshot(item)?.address;
		if (typeof address !== "string" || address === "") return undefined;
		const form = listAddressForm(address);
		if (form.normal) forms.add(form.address);
	}
	return forms;
}

type EventClass = "attributed" | "another" | "unattributed";

/** C3 (ruling 1): the class of a readable event. */
function classOf(
	event: ReadEvent,
	fields: Snapshot,
	contactId: string,
	forms: ReadonlySet<string>,
): EventClass {
	if (fields.contact_id === contactId) return "attributed";
	if (!event.normal_address || typeof fields.address !== "string")
		return "unattributed";
	return forms.has(fields.address) ? "attributed" : "another";
}

/**
 * C3 (ruling 2 a): an unattributed event that may hold. A definite opt-out kind, or an
 * inbound kind whose text was over-long or reads, in the engine's words, as a STOP or an
 * uncertain STOP. An opt_in is relevant but lifts and holds nothing, so it is not kept.
 */
function holdsUnattributed(event: ReadEvent, fields: Snapshot): boolean {
	const kind = fields.kind;
	if (typeof kind !== "string") return false;
	if (DEFINITE.has(kind)) return true;
	if (!INBOUND_TEXT_KINDS.has(kind)) return false;
	if (event.over_long) return true;
	const words = inboundReading(fields.text, fields.classification);
	return words === "stop" || words === "stop_uncertain";
}

export interface ScopedEvents {
	/** What the engine is handed: the attributed events and the items that are no records. */
	readonly events: readonly ReadEvent[];
	/** A customer's event that is a plain object but could not be copied (CLM-12). */
	readonly unreadable: boolean;
	/**
	 * C3 (b), C8: per standing unattributed event, in order, its task id, or null when its
	 * id is no task id (its task is then keyed by the row).
	 */
	readonly unattributed: readonly (string | null)[];
}

/** C3 for a customer trigger: the events scoped to the contact, and the standing unattributed ones. */
export function scopeEvents(
	items: readonly unknown[],
	contactId: string,
	forms: ReadonlySet<string>,
): ScopedEvents {
	const read = items.map(readEvent);
	/* C3 (c): the ids the owner cleared, by an owner_cleared_opt_out anywhere in the events. */
	const cleared = new Set<string>();
	for (const { fields } of read)
		if (
			fields?.kind === "owner_cleared_opt_out" &&
			typeof fields.clears_event_id === "string"
		)
			cleared.add(fields.clears_event_id);

	const events: ReadEvent[] = [];
	const unattributed: (string | null)[] = [];
	for (const event of read) {
		const { fields } = event;
		if (fields === undefined) {
			events.push(event);
			continue;
		}
		const cls = classOf(event, fields, contactId, forms);
		switch (cls) {
			case "attributed":
				events.push(event);
				break;
			case "another":
				break;
			case "unattributed": {
				if (!holdsUnattributed(event, fields)) break;
				const id = safeId(fields.id);
				if (id !== undefined && cleared.has(id)) break;
				unattributed.push(taskId(fields.id) ?? null);
				break;
			}
			default: {
				const unreachable: never = cls;
				return unreachable;
			}
		}
	}
	return {
		events,
		unreadable: read.some((event) => event.unreadable),
		unattributed,
	};
}
