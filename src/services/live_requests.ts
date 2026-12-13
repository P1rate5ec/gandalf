import { and, asc, eq, isNull } from "drizzle-orm";
import {
	LIVE_REQUEST_KINDS,
	type LiveRequestKind,
	type LiveRequestOutcome,
	liveCallRequestOutcomes,
	liveCallRequests,
} from "../db/schema.js";
import type { ServiceDeps } from "./deps.js";

/*
 * The brain's side of the owner's word into a live call (D-165). It reads the requests the
 * owner's side wrote for one call, oldest first, that have no outcome yet, and records what became
 * of each. It writes only outcomes: the public role cannot make a request (src/db/runtime_role.ts).
 * Shared by the public brain and nothing of the owner's: it imports no owner code (invariant 1).
 */

/** At most this many requests are taken at one turn; the rest wait for the next. */
export const MAX_REQUESTS_PER_TURN = 5;

export interface PendingLiveRequest {
	readonly id: string;
	readonly kind: LiveRequestKind;
	/** The owner's line for `say`, as stored; checked again before it is said. */
	readonly text: string | null;
}

/** What the session reads and writes, so a test can stand in for the database. */
export interface LiveRequestsPort {
	pending(call_id: string): Promise<PendingLiveRequest[]>;
	settle(
		request_id: string,
		call_id: string,
		outcome: LiveRequestOutcome,
		reason?: string,
	): Promise<void>;
}

const isKind = (value: string): value is LiveRequestKind =>
	(LIVE_REQUEST_KINDS as readonly string[]).includes(value);

const REASON = /^[a-z_]{1,40}$/;

export function liveRequestsOf(deps: ServiceDeps): LiveRequestsPort {
	return {
		async pending(call_id) {
			const rows = await deps.db
				.select({
					id: liveCallRequests.id,
					kind: liveCallRequests.kind,
					text: liveCallRequests.text,
				})
				.from(liveCallRequests)
				.leftJoin(
					liveCallRequestOutcomes,
					eq(liveCallRequestOutcomes.requestId, liveCallRequests.id),
				)
				.where(
					and(
						eq(liveCallRequests.callId, call_id),
						isNull(liveCallRequestOutcomes.requestId),
					),
				)
				.orderBy(asc(liveCallRequests.createdAt), asc(liveCallRequests.id))
				.limit(MAX_REQUESTS_PER_TURN);
			// A kind this code does not know is never acted on (fail closed); it is refused.
			return rows.map((row) => ({
				id: row.id,
				kind: isKind(row.kind) ? row.kind : ("unknown" as LiveRequestKind),
				text: row.text,
			}));
		},
		async settle(request_id, call_id, outcome, reason) {
			await deps.db
				.insert(liveCallRequestOutcomes)
				.values({
					requestId: request_id,
					callId: call_id,
					outcome,
					reason: reason !== undefined && REASON.test(reason) ? reason : null,
					at: deps.clock.now(),
				})
				.onConflictDoNothing({ target: liveCallRequestOutcomes.requestId });
		},
	};
}

/** Every request of a call that never got an outcome is closed as `ended_first` (the call ended). */
export async function closeLiveRequests(
	deps: ServiceDeps,
	call_id: string,
): Promise<number> {
	const port = liveRequestsOf(deps);
	let closed = 0;
	for (;;) {
		const open = await port.pending(call_id);
		if (open.length === 0) return closed;
		for (const request of open) {
			await port.settle(request.id, call_id, "ended_first");
			closed++;
		}
	}
}
