import { and, asc, count, eq, lte } from "drizzle-orm";
import { outboundApprovals, outboundMessages } from "../../db/schema.js";
import type { ServiceDeps } from "../deps.js";

/*
 * "Sending stalled" for the owner's Today: messages he approved that have not gone out past the
 * configured time (config/business messaging.stalled_after_minutes). A count and the oldest one's
 * age in minutes, and nothing else: no name, no address, no words (invariant 6). A message that was
 * sent, failed or was stopped is not here; one held back (sending off, a quiet hour, an outage) is.
 */

export interface SendingStalled {
	readonly count: number;
	/** Whole minutes since the oldest of them was approved. */
	readonly oldest_minutes: number;
	/** The threshold it was counted against. */
	readonly after_minutes: number;
}

/** undefined: nothing approved waits past the threshold. */
export async function sendingStalled(
	deps: ServiceDeps,
): Promise<SendingStalled | undefined> {
	const after_minutes = deps.config.messaging.stalled_after_minutes;
	const now = deps.clock.now();
	const before = new Date(now.getTime() - after_minutes * 60_000);
	const stalled = and(
		eq(outboundMessages.status, "approved"),
		lte(outboundApprovals.approvedAt, before),
	);
	const [counted] = await deps.db
		.select({ n: count() })
		.from(outboundMessages)
		.innerJoin(
			outboundApprovals,
			eq(outboundApprovals.messageId, outboundMessages.id),
		)
		.where(stalled);
	const n = counted?.n ?? 0;
	if (n === 0) return undefined;
	const [oldest] = await deps.db
		.select({ at: outboundApprovals.approvedAt })
		.from(outboundMessages)
		.innerJoin(
			outboundApprovals,
			eq(outboundApprovals.messageId, outboundMessages.id),
		)
		.where(stalled)
		.orderBy(asc(outboundApprovals.approvedAt))
		.limit(1);
	const oldest_minutes =
		oldest === undefined
			? after_minutes
			: Math.max(
					after_minutes,
					Math.floor((now.getTime() - oldest.at.getTime()) / 60_000),
				);
	return { count: n, oldest_minutes, after_minutes };
}

/** The owner's words for it: a count and an age, no more. */
export function stalledWords(stalled: SendingStalled): string {
	const age =
		stalled.oldest_minutes < 120
			? `${stalled.oldest_minutes} minutes`
			: stalled.oldest_minutes < 2_880
				? `${Math.floor(stalled.oldest_minutes / 60)} hours`
				: `${Math.floor(stalled.oldest_minutes / 1_440)} days`;
	return `Sending stalled: ${stalled.count === 1 ? "1 message you approved has" : `${stalled.count} messages you approved have`} not gone out; the oldest was approved ${age} ago. Check that sending is on and working.`;
}
