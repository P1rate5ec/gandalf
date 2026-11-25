/**
 * O-6 (T-10), D-030 (SEC-2): the call-cap decision, pure. Counting lives in
 * src/services/spend_caps.ts; this module only judges counts against limits.
 *
 * Three daily buckets: calls with a caller ID (the shared cap, plus a per-number cap), calls
 * whose caller ID is withheld, missing or unparseable, and chats on the website (M9 of the review
 * of 2026-11-24: a chat costs a visitor nothing and must not use up the calls). A call is counted
 * only in its own bucket, so the model-path calls in a window never exceed the bucket caps
 * together.
 *
 * Every limit is checked here at run time as well as at configuration load: a limit that is
 * missing, not a number, not a safe integer or below 1 throws `SpendCapLimitError`, which the
 * session turns into the controlled fallback (never "no cap").
 */

export type SpendCap = "per_number" | "per_day" | "withheld" | "web_chat";
export type SpendCapBucket = "identified" | "withheld" | "web_chat";

/** The configuration key of each cap's limit, under `limits`. */
export const SPEND_CAP_LIMIT_KEYS = Object.freeze({
	per_number: "max_calls_per_number_per_day",
	per_day: "max_calls_per_day",
	withheld: "max_withheld_calls_per_day",
	web_chat: "max_web_chats_per_day",
} as const satisfies Record<SpendCap, string>);

export type SpendCapLimitKey = (typeof SPEND_CAP_LIMIT_KEYS)[SpendCap];

export interface SpendCapLimits {
	readonly per_number: number;
	readonly per_day: number;
	readonly withheld: number;
	readonly web_chat: number;
}

/** A limit that cannot be used. The message names the key only, never a value. */
export class SpendCapLimitError extends Error {
	constructor(key: string) {
		super(`limits.${key} is not a positive safe integer`);
		this.name = "SpendCapLimitError";
	}
}

/** A count that cannot be used (a driver answered something that is not a count). */
export class SpendCapCountError extends Error {
	constructor(which: string) {
		super(`the ${which} count is not a non-negative safe integer`);
		this.name = "SpendCapCountError";
	}
}

function isOwnDataValue(source: object, key: string): unknown {
	// Read the own data property once; an accessor or an inherited value is refused.
	const descriptor = Object.getOwnPropertyDescriptor(source, key);
	if (descriptor === undefined || !("value" in descriptor)) return undefined;
	return descriptor.value;
}

function limitOf(limits: object, key: SpendCapLimitKey): number {
	const value = isOwnDataValue(limits, key);
	if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1)
		throw new SpendCapLimitError(key);
	return value;
}

/** Reads and checks every limit (all of them, whichever bucket the call is in). */
export function readSpendCapLimits(limits: unknown): SpendCapLimits {
	if (typeof limits !== "object" || limits === null)
		throw new SpendCapLimitError("(limits)");
	return {
		per_number: limitOf(limits, SPEND_CAP_LIMIT_KEYS.per_number),
		per_day: limitOf(limits, SPEND_CAP_LIMIT_KEYS.per_day),
		withheld: limitOf(limits, SPEND_CAP_LIMIT_KEYS.withheld),
		web_chat: limitOf(limits, SPEND_CAP_LIMIT_KEYS.web_chat),
	};
}

/** A count from the database: a non-negative safe integer, or the check fails. */
export function checkedCount(value: unknown, which: string): number {
	const n =
		typeof value === "string" && /^\d{1,15}$/.test(value)
			? Number(value)
			: value;
	if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 0)
		throw new SpendCapCountError(which);
	return n;
}

export interface SpendCapCounts {
	/** Other calls in the window from this call's caller ID (0 for a withheld call). */
	readonly from_number: number;
	/** Other calls in the window with a caller ID. */
	readonly identified: number;
	/** Other calls in the window without one. */
	readonly withheld: number;
	/** Other chats on the website in the window. */
	readonly web_chat: number;
}

export interface SpendCapDecision {
	/** The cap that sends this call to the fallback; per_number wins over per_day. */
	readonly over: SpendCap | null;
	/** Every cap this call is over, in order of precedence (for the owner alerts). */
	readonly caps_over: readonly SpendCap[];
	/** Other calls in the window from this call's number (0 without one). */
	readonly calls_from_number: number;
	/** Other calls in the window in this call's own bucket. */
	readonly calls_total: number;
}

/** The decision for one call. `bucket` is the one the call itself is in. */
export function decideSpendCaps(
	bucket: SpendCapBucket,
	counts: SpendCapCounts,
	limits: SpendCapLimits,
): SpendCapDecision {
	const caps_over: SpendCap[] = [];
	if (bucket !== "identified") {
		if (counts[bucket] >= limits[bucket]) caps_over.push(bucket);
		return {
			over: caps_over[0] ?? null,
			caps_over,
			calls_from_number: 0,
			calls_total: counts[bucket],
		};
	}
	if (counts.from_number >= limits.per_number) caps_over.push("per_number");
	if (counts.identified >= limits.per_day) caps_over.push("per_day");
	return {
		over: caps_over[0] ?? null,
		caps_over,
		calls_from_number: counts.from_number,
		calls_total: counts.identified,
	};
}
