import type { ClaimChannel, ClaimSkipReason } from "./claim_contract.js";
import type { About } from "./claim_effects.js";
import { type Snapshot, snapshot } from "./claim_facts.js";
import { normaliseAddress, normaliseInstant } from "./claim_normalise.js";
import { canonicalPayload } from "./claim_payload_hash.js";
import { keyOf } from "./idempotency.js";
import { safeId, text } from "./read.js";
import { isOwnerAlert } from "./switches.js";

/*
 * The claimed row and the freshly read candidate, in normal form (spec E-21, E-25;
 * contract C1, C6). Split from claim.ts for size. Pure; nothing here throws. Everything
 * is read from copies taken once (claim_facts.ts snapshot), and what is checked here is
 * what the engine and the payload are then given.
 */

export interface Row {
	readonly trigger_id: string;
	readonly idempotency_key: string;
	readonly contact_id: string;
	readonly address: string;
	readonly attempts: number;
}

/** The copies of the claim's parts; undefined where a part is no readable plain object. */
export interface ClaimShell {
	readonly row: Snapshot | undefined;
	readonly facts: Snapshot | undefined;
	readonly candidate: Snapshot | undefined;
	readonly contact: Snapshot | undefined;
	readonly subject: Snapshot | undefined;
}

/** The candidate in normal form. */
export interface Fresh {
	readonly now: string;
	readonly facts: Snapshot;
	readonly contact_id: string;
	readonly subject_id: string;
	readonly occurrence: string;
	readonly address: string;
	readonly channel: ClaimChannel;
	/** The contact's erased_at as read. */
	readonly erased_at: unknown;
	/** The engine's candidate: the copies read here, never the input's own objects. */
	readonly candidate: Snapshot;
	/** A plain-data copy of the candidate's message. */
	readonly message: unknown;
}

export type Read<T> =
	| { ok: true; value: T }
	| { ok: false; reason: ClaimSkipReason };

function refuse(reason: ClaimSkipReason): {
	ok: false;
	reason: ClaimSkipReason;
} {
	return { ok: false, reason };
}

export function readShell(rowValue: unknown, factsValue: unknown): ClaimShell {
	const facts = snapshot(factsValue);
	const candidate = snapshot(facts?.candidate);
	return {
		row: snapshot(rowValue),
		facts,
		candidate,
		contact: snapshot(candidate?.contact),
		subject: snapshot(candidate?.subject),
	};
}

/** What an owner task may name: read leniently, so that a refusal can still tell the owner. */
export function aboutOf(shell: ClaimShell): About {
	const trigger = shell.row?.trigger_id;
	return {
		owner_alert: isOwnerAlert(trigger),
		trigger_id: safeId(trigger) ?? null,
		contact_id: safeId(shell.row?.contact_id) ?? null,
		subject_id: safeId(shell.subject?.id) ?? null,
		row_id: safeId(shell.row?.id) ?? null,
	};
}

/** The claimed row when every part of it is readable; undefined otherwise (row_invalid). */
export function readRow(row: Snapshot | undefined): Row | undefined {
	if (row === undefined) return undefined;
	const trigger_id = text(row.trigger_id);
	const idempotency_key = text(row.idempotency_key);
	const contact_id = text(row.contact_id);
	const address = text(row.address);
	const attempts = row.attempts;
	if (
		text(row.id) === undefined ||
		trigger_id === undefined ||
		idempotency_key === undefined ||
		contact_id === undefined ||
		address === undefined ||
		normaliseInstant(row.due_at) === undefined ||
		typeof attempts !== "number" ||
		!Number.isSafeInteger(attempts) ||
		attempts < 0
	)
		return undefined;
	return { trigger_id, idempotency_key, contact_id, address, attempts };
}

/**
 * A plain-data copy, read back from its canonical text (so it is exactly what a later
 * canonical writing of it gives); undefined when the value is not plain data.
 */
function plainCopy(value: unknown): { copy: unknown } | undefined {
	try {
		return { copy: JSON.parse(canonicalPayload(value)) as unknown };
	} catch {
		return undefined;
	}
}

/** C1: the claim instant and the candidate in normal form, or the typed refusal. */
export function readFresh(nowValue: unknown, shell: ClaimShell): Read<Fresh> {
	const now = normaliseInstant(nowValue);
	if (now === undefined) return refuse("instant_not_normalisable");
	const { facts, candidate, contact, subject } = shell;
	if (facts === undefined) return refuse("facts_incomplete");
	if (candidate === undefined || contact === undefined || subject === undefined)
		return refuse("invalid_input");
	const contact_id = text(contact.id);
	const subject_id = text(subject.id);
	const occurrence = text(candidate.occurrence);
	if (
		contact_id === undefined ||
		subject_id === undefined ||
		occurrence === undefined
	)
		return refuse("invalid_input");
	const address = normaliseAddress(contact.channel, contact.address);
	if (!address.ok) return refuse(address.reason);

	const started_at = normaliseInstant(candidate.started_at);
	const due_at = normaliseInstant(candidate.due_at);
	const latest = candidate.latest_at;
	const latest_at =
		latest === undefined || latest === null ? null : normaliseInstant(latest);
	if (
		started_at === undefined ||
		due_at === undefined ||
		latest_at === undefined
	)
		return refuse("instant_not_normalisable");
	/* What cannot be written down exactly cannot be hashed and transmitted as the same thing. */
	const message = plainCopy(candidate.message);
	if (message === undefined) return refuse("invalid_input");

	return {
		ok: true,
		value: {
			now,
			facts,
			contact_id,
			subject_id,
			occurrence,
			address: address.address,
			channel: address.channel,
			erased_at: contact.erased_at,
			candidate: {
				...candidate,
				contact: { ...contact, address: address.address },
				subject,
				message: message.copy,
				started_at,
				due_at,
				latest_at,
			},
			message: message.copy,
		},
	};
}

/**
 * C6: null when the claimed row is the fresh candidate's (same contact, the key keyOf
 * gives the fresh candidate under the row's trigger, same normalised address); else the
 * typed refusal. Nothing goes to the address the row was queued for, nor to the new one.
 */
export function rowMismatch(row: Row, fresh: Fresh): ClaimSkipReason | null {
	const key = keyOf({
		trigger_id: row.trigger_id,
		contact_id: fresh.contact_id,
		subject_id: fresh.subject_id,
		occurrence: fresh.occurrence,
	});
	if (row.contact_id !== fresh.contact_id || row.idempotency_key !== key)
		return "row_mismatch";
	const queued = normaliseAddress(fresh.channel, row.address);
	if (!queued.ok || queued.address !== fresh.address) return "address_changed";
	return null;
}
