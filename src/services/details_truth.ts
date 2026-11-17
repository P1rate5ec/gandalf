import { and, eq, inArray } from "drizzle-orm";
import { pendingActions, tasks } from "../db/schema.js";
import { recordAudit } from "./audit.js";
import type { ServiceDeps } from "./deps.js";
import { DETAILS, REVIEW } from "./settle_details.js";

/*
 * Task 15 rebuild (D-027), EC-7 / W2-4: an owner task about caller details never contradicts what
 * is stored. The default texts in settle_details.ts say nothing was stored, which is true only
 * when no details action of the call was confirmed; once one was, these texts are used instead.
 * Fixed text only: no caller data. Every function runs inside its caller's transaction.
 */

export const AFTER_CONFIRMED = {
	/** The caller rejected newer details after confirming earlier ones on the same call. */
	rejected:
		"The caller rejected or corrected the details read back, and the call ended before new details were confirmed. The details the caller confirmed earlier on this call are kept; call back to check what should change.",
	/** Newer details closed mid-call unconfirmed, after earlier ones were confirmed. */
	unconfirmed:
		"The newer details read back were not confirmed during the call and are not on the contact; the call record has them. The details the caller confirmed earlier on this call are kept.",
} as const;

/** What the review task becomes once the call's latest details action is confirmed. */
export const CONFIRMED_LATER = {
	title: "Caller details confirmed later in the call",
	body: "The caller's details were read back earlier on this call without an answer, then read back again and confirmed by the caller. Check the contact if anything looks wrong.",
} as const;

/** True when a details action of the call was confirmed. */
export async function detailsConfirmedOnCall(
	deps: ServiceDeps,
	call_id: string,
): Promise<boolean> {
	const [row] = await deps.db
		.select({ id: pendingActions.id })
		.from(pendingActions)
		.where(
			and(
				eq(pendingActions.callId, call_id),
				eq(pendingActions.toolName, DETAILS),
				eq(pendingActions.status, "confirmed"),
			),
		)
		.limit(1);
	return row !== undefined;
}

/**
 * The call's latest details action is confirmed: the mid-call review task (which says they are
 * unconfirmed and not stored) is rewritten to what is true and closed as done. Idempotent.
 */
export async function retireReviewTask(
	deps: ServiceDeps,
	call_id: string,
): Promise<void> {
	const now = deps.clock.now();
	const open = await deps.db
		.select({ id: tasks.id })
		.from(tasks)
		.where(
			and(
				eq(tasks.callId, call_id),
				eq(tasks.kind, REVIEW.kind),
				eq(tasks.title, REVIEW.title),
				inArray(tasks.status, ["open", "in_progress", "done"]),
			),
		);
	for (const task of open) {
		await deps.db
			.update(tasks)
			.set({
				title: CONFIRMED_LATER.title,
				body: CONFIRMED_LATER.body,
				status: "done",
				updatedAt: now,
			})
			.where(eq(tasks.id, task.id));
		await recordAudit(deps.db, {
			actor_type: "system",
			action: "task_resolved_by_confirmation",
			entity_type: "task",
			entity_id: task.id,
			call_id,
			data: { kind: REVIEW.kind, tool_name: DETAILS },
			at: now,
		});
	}
}
