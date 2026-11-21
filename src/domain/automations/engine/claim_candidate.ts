import {
	type ClaimChannel,
	type ClaimSkipReason,
	STOP_CONFIRMATION_OCCURRENCE,
	STOP_CONFIRMATION_TRIGGER_ID,
} from "./claim_contract.js";
import {
	type About,
	faultOf,
	type Refusal,
	skipOf,
	taskId,
} from "./claim_effects.js";
import { normaliseAddress, normaliseInstant } from "./claim_normalise.js";
import { canonicalPayload } from "./claim_payload_hash.js";
import { lenientField, type Snapshot, snapshot } from "./claim_read.js";
import { IDEMPOTENCY_KEY_PREFIX, keyOf } from "./idempotency.js";
import { isRecord, positiveInteger, text } from "./read.js";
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
	/** Times leased, this lease included: a positive safe integer (C7). */
	readonly claims: number;
}

/** The copies of the claim's parts; undefined where a part is no readable plain object. */
export interface ClaimShell {
	/** The row as given: read field by field for an owner task when it cannot be copied. */
	readonly row_given: unknown;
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
	/** The candidate's due_at and latest_at, normalised (latest_at null when not given). */
	readonly due_at: string;
	readonly latest_at: string | null;
	/** The contact's erased_at as read. */
	readonly erased_at: unknown;
	/** The engine's candidate: the copies read here, never the input's own objects. */
	readonly candidate: Snapshot;
	/** A plain-data copy of the candidate's message. */
	readonly message: unknown;
}

export type Read<T> = { ok: true; value: T } | { ok: false; refusal: Refusal };

function refuse(reason: ClaimSkipReason): { ok: false; refusal: Refusal } {
	return { ok: false, refusal: skipOf(reason) };
}

export function readShell(rowValue: unknown, factsValue: unknown): ClaimShell {
	const facts = snapshot(factsValue);
	const candidate = snapshot(facts?.candidate);
	return {
		row_given: rowValue,
		row: snapshot(rowValue),
		facts,
		candidate,
		contact: snapshot(candidate?.contact),
		subject: snapshot(candidate?.subject),
	};
}

/** The task id part of an idempotency key ("fu1:" and a task id), or null. */
function keyIdOf(key: unknown): string | null {
	if (typeof key !== "string" || !key.startsWith(IDEMPOTENCY_KEY_PREFIX))
		return null;
	return taskId(key.slice(IDEMPOTENCY_KEY_PREFIX.length)) ?? null;
}

/**
 * What an owner task may name: read leniently, so that a refusal can still tell the
 * owner. A row that cannot be copied whole is read field by field (an unreadable field is
 * absent), so an owner alert behind one accessor still names itself (CLM-12). Every id is
 * a task id (C8, ruling 10: never digits only) or null. The subject is the candidate's:
 * it is named only once C6 has bound the candidate to the row (see unbound), and by C7's
 * dead letters, which keep the emergency's one key.
 */
export function aboutOf(shell: ClaimShell): About {
	const { row, row_given } = shell;
	const rowField = (key: string): unknown =>
		row !== undefined
			? row[key]
			: isRecord(row_given)
				? lenientField(row_given, key)
				: undefined;
	const trigger = rowField("trigger_id");
	return {
		owner_alert: isOwnerAlert(trigger),
		trigger_id: taskId(trigger) ?? null,
		contact_id: taskId(rowField("contact_id")) ?? null,
		subject_id: taskId(shell.subject?.id) ?? null,
		row_id: taskId(rowField("id")) ?? null,
		key_id: keyIdOf(rowField("idempotency_key")),
	};
}

/**
 * C8 (ruling 6, CLM-18): what a refusal decided before C6 has bound the fresh candidate to
 * the row may name. The candidate's subject is not known to be this row's, so none is
 * named, and the task is keyed by the row.
 */
export function unbound(about: About): About {
	return { ...about, subject_id: null };
}

/** The claimed row when every part of it is readable; undefined otherwise (row_invalid). */
export function readRow(row: Snapshot | undefined): Row | undefined {
	if (row === undefined) return undefined;
	const trigger_id = text(row.trigger_id);
	const idempotency_key = text(row.idempotency_key);
	const contact_id = text(row.contact_id);
	const address = text(row.address);
	const attempts = row.attempts;
	const claims = positiveInteger(row.claims);
	if (
		text(row.id) === undefined ||
		trigger_id === undefined ||
		idempotency_key === undefined ||
		contact_id === undefined ||
		address === undefined ||
		normaliseInstant(row.due_at) === undefined ||
		claims === undefined ||
		typeof attempts !== "number" ||
		!Number.isSafeInteger(attempts) ||
		attempts < 0
	)
		return undefined;
	return {
		trigger_id,
		idempotency_key,
		contact_id,
		address,
		attempts,
		claims,
	};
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

/** The candidate in normal form, read before C6; its message is read once C6 has passed. */
export type Unbound = Omit<Fresh, "candidate" | "message"> & {
	readonly parts: {
		readonly candidate: Snapshot;
		readonly contact: Snapshot;
		readonly subject: Snapshot;
		readonly started_at: string;
	};
};

/**
 * C1: the claim instant and the candidate in normal form, or the typed refusal. Facts
 * that are absent or no readable record are the fault facts_incomplete (C12). Every
 * refusal here comes before C6 has bound the candidate to the row (C8, ruling 6).
 */
export function readFresh(nowValue: unknown, shell: ClaimShell): Read<Unbound> {
	const now = normaliseInstant(nowValue);
	if (now === undefined) return refuse("instant_not_normalisable");
	const { facts, candidate, contact, subject } = shell;
	if (facts === undefined)
		return { ok: false, refusal: faultOf("facts_incomplete") };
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
			due_at,
			latest_at,
			erased_at: contact.erased_at,
			parts: { candidate, contact, subject, started_at },
		},
	};
}

/**
 * The candidate's message as plain data, once C6 has bound the candidate to the row:
 * what cannot be written down exactly cannot be hashed and transmitted as the same thing
 * (invalid_input). The engine is handed the copies read here, never the input's objects.
 */
export function readMessage(fresh: Unbound): Read<Fresh> {
	const { parts, ...core } = fresh;
	const { candidate, contact, subject, started_at } = parts;
	const message = plainCopy(candidate.message);
	if (message === undefined) return refuse("invalid_input");
	return {
		ok: true,
		value: {
			...core,
			candidate: {
				...candidate,
				contact: { ...contact, address: core.address },
				subject,
				message: message.copy,
				started_at,
				due_at: core.due_at,
				latest_at: core.latest_at,
			},
			message: message.copy,
		},
	};
}

/**
 * C6: null when the claimed row is the fresh candidate's (same contact, the key keyOf
 * gives the fresh candidate under the row's trigger, same normalised address); else the
 * typed refusal. Nothing goes to the address the row was queued for, nor to the new one.
 * C11: a STOP confirmation's occurrence is the one constant, compared exactly, so nothing
 * the row supplies makes a second key for one STOP.
 */
export function rowMismatch(row: Row, fresh: Unbound): ClaimSkipReason | null {
	if (
		row.trigger_id === STOP_CONFIRMATION_TRIGGER_ID &&
		fresh.occurrence !== STOP_CONFIRMATION_OCCURRENCE
	)
		return "row_mismatch";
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
