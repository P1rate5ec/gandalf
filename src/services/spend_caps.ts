import { and, eq, gt, ne, notInArray, type SQL, sql } from "drizzle-orm";
import { calls } from "../db/schema.js";
import {
	WEB_CHAT_PROVIDER,
	WEB_FORM_PROVIDERS,
} from "../domain/shared/web_forms.js";
import {
	checkedCount,
	decideSpendCaps,
	readSpendCapLimits,
	type SpendCap,
	type SpendCapDecision,
} from "../domain/spend_caps/index.js";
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
	/** The other calls in this call's own bucket (D-030; M9). */
	calls_total: number;
}

/**
 * Counts the rows of the call's bucket already stored with started_at after (started_at - window),
 * excluding call_id. per_number wins when both are over.
 * D-030 round 2 (CR-1, CR-2): there is no upper bound on a row's start time. A row whose start
 * time is later than this call's (it read the clock later but was stored first, or this call's
 * clock stepped back) still counts, so calls whose rows land out of order count each other and a
 * clock stepping back hides nothing. A burst of same-instant calls may then be capped slightly
 * below the limit (CR-8, accepted: it fails closed and every call is still answered).
 * Task 13b Part F: rows marked is_simulated (simulator, developer chat, seed; never settable by a
 * caller or transport) are not counted; every other row is. The check itself runs for every call.
 *
 * D-030 (SEC-2): a call whose stored caller ID is null (withheld, missing or unparseable) counts
 * only in the withheld bucket (`limits.max_withheld_calls_per_day`); a call with a caller ID
 * counts in the shared cap and its number's cap, never in the withheld bucket; a chat on the
 * website counts with the chats alone (`limits.max_web_chats_per_day`, M9). Every limit and
 * count is checked at run time; anything unusable throws, and the session treats a throw that is
 * not an outage as a capped call (invariant 7).
 */
export async function checkSpendCaps(
	deps: ServiceDeps,
	call: {
		call_id: string;
		from_e164: string | null;
		started_at: Date;
		/** The stored provider; unset is not a chat. */
		provider?: string;
	},
): Promise<SpendCapVerdict> {
	// Read once, checked before any query: a bad limit never means "no cap".
	const limits = readSpendCapLimits(deps.config?.limits);
	const startedAtMs = call.started_at.getTime();
	if (!Number.isFinite(startedAtMs))
		throw new RangeError("the call's start time is not a valid time");
	const since = new Date(startedAtMs - SPEND_CAP_WINDOW_MS);
	// D-030 round 2 (CR-4): one rule decides the bucket, for this call and for the stored rows:
	// the stored caller ID, null meaning withheld. It is not normalised again here.
	const from = call.from_e164;
	if (from !== null && typeof from !== "string")
		throw new TypeError("the stored caller ID is neither text nor null");
	const chat = call.provider === WEB_CHAT_PROVIDER && from === null;
	const isChat = sql`${calls.provider} = ${WEB_CHAT_PROVIDER}`;
	const counted = (where: SQL) =>
		sql<number>`count(*) filter (where ${calls.fromE164} is null and ${where})::int`;
	const [row] = await deps.db
		.select({
			identified: sql<number>`count(*) filter (where ${calls.fromE164} is not null)::int`,
			withheld: counted(sql`not (${isChat})`),
			web_chat: counted(isChat),
			from_number:
				from === null
					? sql<number>`0`
					: sql<number>`count(*) filter (where ${calls.fromE164} = ${from})::int`,
		})
		.from(calls)
		.where(
			and(
				gt(calls.startedAt, since),
				ne(calls.id, call.call_id),
				// NOT NULL in the schema: every row not marked simulated counts.
				eq(calls.isSimulated, false),
				// A form of the website runs no model (it has limits of its own, src/http/site).
				notInArray(calls.provider, [...WEB_FORM_PROVIDERS]),
			),
		);
	if (row === undefined) throw new Error("the cap count returned no row");
	const decision: SpendCapDecision = decideSpendCaps(
		chat ? "web_chat" : from === null ? "withheld" : "identified",
		{
			identified: checkedCount(row.identified, "identified"),
			withheld: checkedCount(row.withheld, "withheld"),
			web_chat: checkedCount(row.web_chat, "web chat"),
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
