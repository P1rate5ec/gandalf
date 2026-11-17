import { and, eq } from "drizzle-orm";
import { calls, pendingActions } from "../db/schema.js";
import type { DbOrTx, Tx } from "./deps.js";

/*
 * Task 15 rebuild (D-027), EC-3: nothing is proposed on a call that has ended. Checked inside the
 * proposing transaction, after the call row is locked, so a proposal racing the end either
 * commits before `ended_at` is set (and the end's settle pass closes it) or sees it and refuses.
 */

/** A proposal on an ended call; carries the fixed code the registry reports. */
export class CallEndedError extends Error {
	readonly code = "call_ended";
	constructor(readonly call_id: string) {
		super("the call has ended");
		this.name = "CallEndedError";
	}
}

/** Under the call row's lock: throws CallEndedError when the call has ended. */
export async function refuseEndedCall(tx: Tx, call_id: string): Promise<void> {
	const [row] = await tx
		.select({ endedAt: calls.endedAt })
		.from(calls)
		.where(eq(calls.id, call_id));
	if (row?.endedAt !== null && row?.endedAt !== undefined)
		throw new CallEndedError(call_id);
}

/**
 * True when the call holds a `proposed` action: one that committed between the end's settle
 * pass and `ended_at` being set (the race around the end). The end closes it with a second pass.
 */
export async function hasProposedAction(
	db: DbOrTx,
	call_id: string,
): Promise<boolean> {
	const [row] = await db
		.select({ id: pendingActions.id })
		.from(pendingActions)
		.where(
			and(
				eq(pendingActions.callId, call_id),
				eq(pendingActions.status, "proposed"),
			),
		)
		.limit(1);
	return row !== undefined;
}
