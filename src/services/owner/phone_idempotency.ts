import { and, eq, lt } from "drizzle-orm";
import { ownerAgentPhoneIdempotency } from "../../db/schema.js";
import { IDEMPOTENT_RESPONSE_MAX } from "../../db/schema_field.js";
import type { ServiceDeps } from "../deps.js";

/*
 * Replay keys for the phone's safe actions (lane field, D-168). The phone gives each action it may
 * have to send again (from its offline queue, or after a timeout) an `Idempotency-Key`. The first
 * request with a key claims it; the answer, when it is a 2xx, is kept, and a later request with the
 * same key and the same words gets that answer back without doing anything again.
 *
 * - A key sent again with other words (another route, other parameters, another body) is refused.
 * - While the first request runs, a second is told to wait (`in_progress`).
 * - A claim whose request never finished (the computer stopped in the middle) is past the running
 *   age: the computer cannot tell whether it was done, so it says so (`unsure`) and does not do it
 *   again. The owner looks and decides.
 * - A 4xx answer is not kept: the request was refused before anything was done, so the claim is
 *   dropped and a retry is judged afresh.
 * - A 5xx answer may have come after part of the work was written (FL-332), so the claim stays
 *   "running", exactly like a request that never finished: a retry is told to wait, then `unsure`,
 *   and is never done a second time.
 * - Keys older than seven days are deleted as new ones are claimed.
 */

/** How long a key is remembered. */
export const KEEP_MS = 7 * 24 * 60 * 60 * 1000;
/** A request still running after this is taken as one that never finished. */
export const RUNNING_MS = 2 * 60 * 1000;

export const IDEMPOTENCY_KEY = /^[A-Za-z0-9_-]{16,64}$/;

export type Claim =
	| { readonly kind: "claimed" }
	| { readonly kind: "replay"; readonly status: number; readonly body: string }
	| { readonly kind: "reused" }
	| { readonly kind: "in_progress" }
	| { readonly kind: "unsure" };

export async function claimKey(
	deps: ServiceDeps,
	input: {
		readonly device_id: string;
		readonly key: string;
		readonly route: string;
		readonly request_sha256: string;
	},
): Promise<Claim> {
	const now = deps.clock.now();
	await deps.db
		.delete(ownerAgentPhoneIdempotency)
		.where(
			lt(
				ownerAgentPhoneIdempotency.createdAt,
				new Date(now.getTime() - KEEP_MS),
			),
		);
	const made = await deps.db
		.insert(ownerAgentPhoneIdempotency)
		.values({
			deviceId: input.device_id,
			key: input.key,
			route: input.route,
			requestSha256: input.request_sha256,
			state: "running",
			createdAt: now,
		})
		.onConflictDoNothing()
		.returning({ key: ownerAgentPhoneIdempotency.key });
	if (made.length === 1) return { kind: "claimed" };
	const [row] = await deps.db
		.select()
		.from(ownerAgentPhoneIdempotency)
		.where(mine(input.device_id, input.key));
	// Deleted between the insert and the read (a failure dropped it): the caller tries once more.
	if (row === undefined) return { kind: "in_progress" };
	if (row.requestSha256 !== input.request_sha256 || row.route !== input.route)
		return { kind: "reused" };
	if (row.state === "done" && row.status !== null && row.response !== null)
		return { kind: "replay", status: row.status, body: row.response };
	return now.getTime() - row.createdAt.getTime() < RUNNING_MS
		? { kind: "in_progress" }
		: { kind: "unsure" };
}

/** What a route knows it wrote before an error answer (FL-332). */
export type Written = "nothing" | "some";

/**
 * Keeps a 2xx answer for replays. Otherwise: a route that said "nothing" was written frees the key;
 * one that said "some" leaves it running (unsure); when the route said neither, a 4xx frees it and a
 * 5xx leaves it running.
 */
export async function finishKey(
	deps: ServiceDeps,
	input: {
		readonly device_id: string;
		readonly key: string;
		readonly status: number;
		readonly body: string;
		readonly written?: Written;
	},
): Promise<void> {
	const where = and(
		mine(input.device_id, input.key),
		eq(ownerAgentPhoneIdempotency.state, "running"),
	);
	if (input.status < 200 || input.status > 299) {
		const free =
			input.written === "nothing" ||
			(input.written === undefined && input.status < 500);
		if (free) await deps.db.delete(ownerAgentPhoneIdempotency).where(where);
		return;
	}
	await deps.db
		.update(ownerAgentPhoneIdempotency)
		.set({
			state: "done",
			status: input.status,
			// Every safe action answers ids and fixed words, far below the cap; a longer answer is
			// still remembered as done, so a retry never does it twice.
			response:
				input.body.length <= IDEMPOTENT_RESPONSE_MAX
					? input.body
					: JSON.stringify({ done: true }),
			finishedAt: deps.clock.now(),
		})
		.where(where);
}

const mine = (device_id: string, key: string) =>
	and(
		eq(ownerAgentPhoneIdempotency.deviceId, device_id),
		eq(ownerAgentPhoneIdempotency.key, key),
	);
