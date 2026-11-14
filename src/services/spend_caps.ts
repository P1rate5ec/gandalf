import { and, count, eq, gt, lte, ne, sql } from "drizzle-orm";
import { calls } from "../db/schema.js";
import type { ServiceDeps } from "./deps.js";

/** O-6 (T-10): the spend caps count calls over a rolling 24 hours in UTC. */
export const SPEND_CAP_WINDOW_MS = 86_400_000;

export type SpendCap = "per_number" | "per_day";

export interface SpendCapVerdict {
	over: SpendCap | null;
	calls_from_number: number;
	calls_total: number;
}

/**
 * Counts calls with started_at in (started_at - window, started_at], excluding call_id. per_number wins when both are over.
 * Task 13b Part F: rows marked is_simulated (simulator, developer chat, seed; never settable by a
 * caller or transport) are not counted; every other row is. The check itself runs for every call.
 */
export async function checkSpendCaps(
	deps: ServiceDeps,
	call: { call_id: string; from_e164: string | null; started_at: Date },
): Promise<SpendCapVerdict> {
	const since = new Date(call.started_at.getTime() - SPEND_CAP_WINDOW_MS);
	const from = call.from_e164;
	const [row] = await deps.db
		.select({
			total: count(),
			from_number:
				from === null
					? sql<number>`0`
					: sql<number>`count(*) filter (where ${calls.fromE164} = ${from})::int`,
		})
		.from(calls)
		.where(
			and(
				gt(calls.startedAt, since),
				lte(calls.startedAt, call.started_at),
				ne(calls.id, call.call_id),
				// NOT NULL in the schema: every row not marked simulated counts.
				eq(calls.isSimulated, false),
			),
		);
	const calls_total = Number(row?.total ?? 0);
	const calls_from_number = Number(row?.from_number ?? 0);
	const { limits } = deps.config;
	let over: SpendCap | null = null;
	// A withheld caller ID is no identity, so withheld calls are never grouped.
	if (from !== null && calls_from_number >= limits.max_calls_per_number_per_day)
		over = "per_number";
	else if (calls_total >= limits.max_calls_per_day) over = "per_day";
	return { over, calls_from_number, calls_total };
}
