import { and, eq, gt, lte, ne, sql } from "drizzle-orm";
import { calls } from "../db/schema.js";
import {
	checkedCount,
	decideSpendCaps,
	readSpendCapLimits,
	type SpendCap,
	type SpendCapDecision,
} from "../domain/spend_caps/index.js";
import { callerIdOrNull } from "./caller_id.js";
import type { ServiceDeps } from "./deps.js";

export {
	SPEND_CAP_LIMIT_KEYS,
	type SpendCap,
	SpendCapCountError,
	SpendCapLimitError,
} from "../domain/spend_caps/index.js";

/** O-6 (T-10): the spend caps count calls over a rolling 24 hours in UTC. */
export const SPEND_CAP_WINDOW_MS = 86_400_000;

export interface SpendCapVerdict {
	over: SpendCap | null;
	/** Every cap this call is over (two at most: per_number and per_day). */
	caps_over: readonly SpendCap[];
	calls_from_number: number;
	/** The other calls in this call's own bucket: with a caller ID, or withheld (D-030). */
	calls_total: number;
}

/**
 * Counts calls with started_at in (started_at - window, started_at], excluding call_id. per_number wins when both are over.
 * Task 13b Part F: rows marked is_simulated (simulator, developer chat, seed; never settable by a
 * caller or transport) are not counted; every other row is. The check itself runs for every call.
 *
 * D-030 (SEC-2): a call whose stored caller ID is null (withheld, missing or unparseable) counts
 * only in the withheld bucket (`limits.max_withheld_calls_per_day`); a call with a caller ID
 * counts in the shared cap and its number's cap, never in the withheld bucket. Every limit and
 * count is checked at run time; anything unusable throws, and the session treats a throw that is
 * not an outage as a capped call (invariant 7).
 */
export async function checkSpendCaps(
	deps: ServiceDeps,
	call: { call_id: string; from_e164: string | null; started_at: Date },
): Promise<SpendCapVerdict> {
	// Read once, checked before any query: a bad limit never means "no cap".
	const limits = readSpendCapLimits(deps.config?.limits);
	const startedAtMs = call.started_at.getTime();
	if (!Number.isFinite(startedAtMs))
		throw new RangeError("the call's start time is not a valid time");
	const startedAt = new Date(startedAtMs);
	const since = new Date(startedAtMs - SPEND_CAP_WINDOW_MS);
	// The stored value is already normalised; anything that is not E.164 is withheld here too.
	const from = callerIdOrNull(call.from_e164);
	const [row] = await deps.db
		.select({
			identified: sql<number>`count(*) filter (where ${calls.fromE164} is not null)::int`,
			withheld: sql<number>`count(*) filter (where ${calls.fromE164} is null)::int`,
			from_number:
				from === null
					? sql<number>`0`
					: sql<number>`count(*) filter (where ${calls.fromE164} = ${from})::int`,
		})
		.from(calls)
		.where(
			and(
				gt(calls.startedAt, since),
				lte(calls.startedAt, startedAt),
				ne(calls.id, call.call_id),
				// NOT NULL in the schema: every row not marked simulated counts.
				eq(calls.isSimulated, false),
			),
		);
	if (row === undefined) throw new Error("the cap count returned no row");
	const decision: SpendCapDecision = decideSpendCaps(
		from === null,
		{
			identified: checkedCount(row.identified, "identified"),
			withheld: checkedCount(row.withheld, "withheld"),
			from_number: checkedCount(row.from_number, "per-number"),
		},
		limits,
	);
	return {
		over: decision.over,
		caps_over: decision.caps_over,
		calls_from_number: decision.calls_from_number,
		calls_total: decision.calls_total,
	};
}
