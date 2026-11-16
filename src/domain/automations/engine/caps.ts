import type { Trigger } from "../schema.js";
import {
	field,
	isRecord,
	parseInstant,
	positiveInteger,
	readList,
	text,
} from "./read.js";
import { isOwnerAlert, type TriggerInfo, triggerInfo } from "./switches.js";

/*
 * Send caps (spec E-08, E-13; registry `caps`). A cap that is not set sends nothing.
 * The owner may lower a registry cap, never raise it. The daily caps are a rolling 24
 * hours, (now - 24h, now], plus anything queued later, so no midnight resets them. "To
 * this contact" is the same contact id OR the same address.
 *
 * The owner alert (the registry's owner_alert, which sends only to the owner,
 * coordinator's ruling 1, invariant 7) has no daily cap and reads no setting: its only
 * bound is the registry's attempt limit per emergency (the same subject).
 */

export const DEFAULT_CROSS_FUNCTION_CAP = 1;

export const CAP_NAMES = Object.freeze([
	"max_sends_per_trigger",
	"per_contact_per_day",
	"per_trigger_per_day",
	"cross_function",
] as const);
export type CapName = (typeof CAP_NAMES)[number];
type TriggerCapName = Exclude<CapName, "cross_function">;
const TRIGGER_CAP_NAMES: readonly TriggerCapName[] = Object.freeze([
	"max_sends_per_trigger",
	"per_contact_per_day",
	"per_trigger_per_day",
]);

export type CapValue = number | "exempt" | null;
export interface EffectiveCaps {
	max_sends_per_trigger: number | null;
	per_contact_per_day: CapValue;
	per_trigger_per_day: CapValue;
	cross_function: CapValue;
}

export type CapVerdict =
	| { ok: true }
	| {
			ok: false;
			reason:
				| "cap_not_set"
				| "max_sends_reached"
				| "attempt_limit_reached"
				| "cap_reached";
			cap: CapName;
	  };

/** Statuses of outbound_messages and of the follow-up queue (spec E-20). */
export const HISTORY_STATUSES = Object.freeze([
	"queued",
	"leased",
	"pending_approval",
	"approved",
	"sent",
	"failed",
	"dead",
	"cancelled",
	"skipped",
] as const);
const STATUS_SET: ReadonlySet<string> = new Set(HISTORY_STATUSES);
/** Rows that never were and never will be a send (ruling A1); all others count. */
const NOT_SENT: ReadonlySet<string> = new Set(["cancelled", "skipped"]);

/**
 * Rows left out of the cross-function cap (E-13), by their trusted trigger id only; a
 * row's free-text purpose is never read (ruling S5).
 */
export const CROSS_FUNCTION_EXEMPT_TRIGGERS = Object.freeze([
	"conversation_reply",
	"keyword_answer",
	"owner_alert",
] as const);
const EXEMPT_SET: ReadonlySet<string> = new Set(CROSS_FUNCTION_EXEMPT_TRIGGERS);

/** Triggers whose number of sends is an owner setting (function 4's lead_follow_up.max_sends). */
const MAX_SENDS_SETTING: Readonly<Record<string, string>> = Object.freeze(
	Object.assign(Object.create(null), {
		new_lead_not_reached: "lead_follow_up_max_sends",
	}),
);
for (const id of Object.keys(MAX_SENDS_SETTING))
	if (triggerInfo(id) === undefined)
		throw new Error(`caps: ${id} is not a registry trigger`);

const DAY_MS = 86_400_000;

export interface HistoryRow {
	readonly idempotency_key: string;
	readonly trigger_id: string;
	readonly contact_id: string;
	readonly subject_id: string;
	readonly address: string;
	readonly at: number;
	readonly status: string;
}

/** One well-formed row, or undefined. Throws when a field cannot be read as data. */
export function parseHistoryRow(value: unknown): HistoryRow | undefined {
	if (!isRecord(value)) return undefined;
	const idempotency_key = text(field(value, "idempotency_key"));
	const trigger_id = text(field(value, "trigger_id"));
	const contact_id = field(value, "contact_id");
	const subject_id = field(value, "subject_id");
	const address = field(value, "address");
	const at = parseInstant(field(value, "at"));
	const status = field(value, "status");
	if (
		idempotency_key === undefined ||
		trigger_id === undefined ||
		typeof contact_id !== "string" ||
		typeof subject_id !== "string" ||
		typeof address !== "string" ||
		at === undefined ||
		typeof status !== "string" ||
		!STATUS_SET.has(status)
	)
		return undefined;
	return {
		idempotency_key,
		trigger_id,
		contact_id,
		subject_id,
		address,
		at,
		status,
	};
}

/** Every row well formed, or undefined (one malformed row spoils the history). */
export function parseHistory(value: unknown): HistoryRow[] | undefined {
	try {
		const items = readList(value);
		if (items === undefined) return undefined;
		const rows: HistoryRow[] = [];
		for (const item of items) {
			const row = parseHistoryRow(item);
			if (row === undefined) return undefined;
			rows.push(row);
		}
		return rows;
	} catch {
		return undefined;
	}
}

/** absent: not given; a positive integer; or invalid (null). */
function setting(
	record: object | undefined,
	key: string,
): number | null | undefined {
	if (record === undefined) return undefined;
	const value = field(record, key);
	return value === undefined ? undefined : (positiveInteger(value) ?? null);
}

function lower(
	base: number | null,
	set: number | null | undefined,
): number | null {
	if (set === undefined) return base;
	if (set === null) return null;
	return base === null ? set : Math.min(base, set);
}

function ownerAlertCaps(trigger: Trigger): EffectiveCaps {
	return {
		max_sends_per_trigger: trigger.caps.max_sends_per_trigger,
		per_contact_per_day: "exempt",
		per_trigger_per_day: "exempt",
		cross_function: "exempt",
	};
}

const NOT_SET: EffectiveCaps = Object.freeze({
	max_sends_per_trigger: null,
	per_contact_per_day: null,
	per_trigger_per_day: null,
	cross_function: null,
});

/** The caps in force for a trigger; null for an unknown trigger. */
export function effectiveCaps(
	triggerId: unknown,
	settings: unknown,
): EffectiveCaps | null {
	const info = triggerInfo(triggerId);
	if (info === undefined) return null;
	if (isOwnerAlert(info.id)) return ownerAlertCaps(info.trigger);
	try {
		let root: object | undefined;
		if (settings !== undefined && settings !== null) {
			if (!isRecord(settings)) return { ...NOT_SET };
			root = settings;
		}
		const caps = root === undefined ? undefined : field(root, "caps");
		const forTrigger =
			caps === undefined || !isRecord(caps) ? undefined : field(caps, info.id);
		const unreadable =
			(caps !== undefined && !isRecord(caps)) ||
			(forTrigger !== undefined && !isRecord(forTrigger));
		const own = unreadable ? undefined : (forTrigger as object | undefined);
		const result: EffectiveCaps = { ...NOT_SET };
		for (const name of TRIGGER_CAP_NAMES) {
			let base: number | null = info.trigger.caps[name];
			const ownerKey = MAX_SENDS_SETTING[info.id];
			if (name === "max_sends_per_trigger" && ownerKey !== undefined) {
				const owner = setting(root, ownerKey);
				if (owner !== undefined) base = owner;
			}
			result[name] = unreadable ? null : lower(base, setting(own, name));
		}
		const cross = setting(root, "cross_function_per_contact_per_day");
		result.cross_function =
			cross === undefined ? DEFAULT_CROSS_FUNCTION_CAP : cross;
		return result;
	} catch {
		return { ...NOT_SET };
	}
}

export interface CapContext {
	readonly contact_id: string;
	readonly subject_id: string;
	readonly address: string;
	readonly now: number;
}

/** The caps verdict on parsed history; the order is caps.test.ts's. */
export function capsVerdict(
	info: TriggerInfo,
	caps: EffectiveCaps,
	context: CapContext,
	history: readonly HistoryRow[],
): CapVerdict {
	for (const cap of CAP_NAMES)
		if (caps[cap] === null) return { ok: false, reason: "cap_not_set", cap };
	const counted = history.filter((row) => !NOT_SENT.has(row.status));
	const ownTrigger = counted.filter((row) => row.trigger_id === info.id);
	const owner = isOwnerAlert(info.id);
	const max = caps.max_sends_per_trigger ?? 0;
	const instanceSends = ownTrigger.filter(
		(row) => row.subject_id === context.subject_id,
	).length;
	if (instanceSends >= max)
		return {
			ok: false,
			reason: owner ? "attempt_limit_reached" : "max_sends_reached",
			cap: "max_sends_per_trigger",
		};
	if (owner) return { ok: true };
	const since = context.now - DAY_MS;
	const toContact = (row: HistoryRow): boolean =>
		row.contact_id === context.contact_id || row.address === context.address;
	const counts: Record<Exclude<CapName, "max_sends_per_trigger">, number> = {
		per_contact_per_day: 0,
		per_trigger_per_day: 0,
		cross_function: 0,
	};
	for (const row of counted) {
		if (!(row.at > since)) continue;
		const mine = row.trigger_id === info.id;
		if (mine) counts.per_trigger_per_day++;
		if (mine && toContact(row)) counts.per_contact_per_day++;
		if (toContact(row) && !EXEMPT_SET.has(row.trigger_id))
			counts.cross_function++;
	}
	for (const cap of [
		"per_contact_per_day",
		"per_trigger_per_day",
		"cross_function",
	] as const) {
		const limit = caps[cap];
		if (typeof limit === "number" && counts[cap] >= limit)
			return { ok: false, reason: "cap_reached", cap };
	}
	return { ok: true };
}

/**
 * input: { trigger_id, contact_id, subject_id, address, history, settings, now }.
 * Unreadable input is not ok: for the owner alert as its attempt limit (nothing proves
 * an attempt is left), for any other trigger as a cap not set.
 */
export function checkCaps(input: unknown): CapVerdict {
	let info: TriggerInfo | undefined;
	const failed = (): CapVerdict => ({
		ok: false,
		reason:
			info !== undefined && isOwnerAlert(info.id)
				? "attempt_limit_reached"
				: "cap_not_set",
		cap: "max_sends_per_trigger",
	});
	if (!isRecord(input)) return failed();
	try {
		info = triggerInfo(field(input, "trigger_id"));
		if (info === undefined) return failed();
		const caps = effectiveCaps(info.id, field(input, "settings"));
		const contact_id = text(field(input, "contact_id"));
		const subject_id = text(field(input, "subject_id"));
		const address = text(field(input, "address"));
		const now = parseInstant(field(input, "now"));
		const history = parseHistory(field(input, "history"));
		if (
			caps === null ||
			contact_id === undefined ||
			subject_id === undefined ||
			address === undefined ||
			now === undefined ||
			history === undefined
		)
			return failed();
		return capsVerdict(
			info,
			caps,
			{ contact_id, subject_id, address, now },
			history,
		);
	} catch {
		return failed();
	}
}
