import { and, eq } from "drizzle-orm";
import { pendingActions } from "../db/schema.js";
import { recordAudit } from "./audit.js";
import { inTransaction, isUuid, lockCall, type ServiceDeps } from "./deps.js";

/** What closed a read-back: the caller's answer (wrong or corrected), or its lapse. */
const VERDICT = {
	declined: "declined",
	superseded: "changed",
	expired: "expired",
} as const;

/** The caller closes by voice or keypad; only the system closes a lapsed read-back. */
export type CloseInput = { call_id: string; action_id: string } & (
	| { status: "declined" | "superseded"; by: "voice" | "dtmf" }
	| { status: "expired"; by: "system" }
);

/**
 * Task 10: the caller declined or corrected the awaited read-back. A guarded update from
 * `proposed` closes the action with `result: { closed_by: "caller", verdict }` and audits
 * `action_declined` or `action_superseded` `{ tool_name, by }`. Task 11 (round-3 note 7): a
 * read-back that lapsed during the call is closed `expired` by the system, with
 * `result: { closed_by: "system", verdict: "expired" }` and no audit of its own (the session
 * audits `action_lapsed`). Returns false, writing nothing, when the action is not this
 * call's or was already resolved. A supersession by a new proposal (`propose`) leaves
 * `result` null; this one does not.
 */
export async function closeAction(
	deps: ServiceDeps,
	input: CloseInput,
): Promise<boolean> {
	if (!isUuid(input.call_id) || !isUuid(input.action_id)) return false;
	return inTransaction(deps, async (tx, txDeps) => {
		await lockCall(tx, input.call_id);
		const now = txDeps.clock.now();
		const [closed] = await tx
			.update(pendingActions)
			.set({
				status: input.status,
				resolvedAt: now,
				result: {
					closed_by: input.by === "system" ? "system" : "caller",
					verdict: VERDICT[input.status],
				},
			})
			.where(
				and(
					eq(pendingActions.id, input.action_id),
					eq(pendingActions.callId, input.call_id),
					eq(pendingActions.status, "proposed"),
				),
			)
			.returning({ tool_name: pendingActions.toolName });
		if (closed === undefined) return false;
		if (input.status === "expired") return true;
		await recordAudit(tx, {
			actor_type: input.by === "dtmf" ? "system" : "receptionist",
			action:
				input.status === "declined" ? "action_declined" : "action_superseded",
			entity_type: "pending_action",
			entity_id: input.action_id,
			call_id: input.call_id,
			data: { tool_name: closed.tool_name, by: input.by },
			at: now,
		});
		return true;
	});
}
