import { and, eq } from "drizzle-orm";
import { pendingActions } from "../db/schema.js";
import { type AuditEvent, recordAudit } from "./audit.js";
import { inTransaction, isUuid, lockCall, type ServiceDeps } from "./deps.js";

/** What closed a read-back: the caller's answer (wrong or corrected), or its lapse. */
const VERDICT = {
	declined: "declined",
	superseded: "changed",
	expired: "expired",
} as const;

/** Task 13 (J.4): the audit a system expiry writes with it (the action is the entity). */
export type SystemCloseAudit =
	| "action_lapsed"
	| "read_back_never_heard"
	| "action_expired_at_call_end"
	| "action_card_withdrawn";

/** The caller closes by voice or keypad; only the system closes a lapsed read-back. */
export type CloseInput = { call_id: string; action_id: string } & (
	| { status: "declined" | "superseded"; by: "voice" | "dtmf" }
	| { status: "expired"; by: "system"; audit?: SystemCloseAudit }
);

/**
 * Task 10: a guarded update from `proposed` closes the action. The caller's decline or
 * correction gets `result: { closed_by: "caller", verdict }` and audits `action_declined` or
 * `action_superseded` `{ tool_name, by }`. Task 11: a system expiry gets `{ closed_by:
 * "system", verdict: "expired" }` and only the audit `audit` names (task 13, J.4; same
 * transaction). False, writing nothing, when the action is not this call's or not proposed.
 * Task 13's settling half is in action_settle.ts (split for the 400-line rule).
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
			.returning({
				tool_name: pendingActions.toolName,
				spoken_at: pendingActions.readBackSpokenAt,
			});
		if (closed === undefined) return false;
		const { tool_name } = closed;
		let audit: Pick<AuditEvent, "actor_type" | "action" | "data">;
		if (input.status !== "expired")
			audit = {
				actor_type: input.by === "dtmf" ? "system" : "receptionist",
				action:
					input.status === "declined" ? "action_declined" : "action_superseded",
				data: { tool_name, by: input.by },
			};
		else if (input.audit === "action_expired_at_call_end")
			audit = {
				actor_type: "system",
				action: input.audit,
				data: { tool_name, heard: closed.spoken_at !== null },
			};
		else if (input.audit !== undefined)
			audit = {
				actor_type: "receptionist",
				action: input.audit,
				data: { tool_name },
			};
		else return true;
		await recordAudit(tx, {
			...audit,
			entity_type: "pending_action",
			entity_id: input.action_id,
			call_id: input.call_id,
			at: now,
		});
		return true;
	});
}
