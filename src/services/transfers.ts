import { and, desc, eq, or, sql } from "drizzle-orm";
import { auditEvents } from "../db/schema.js";
import { recordAudit } from "./audit.js";
import { inTransaction, lockCall, type ServiceDeps } from "./deps.js";

/** The `transfer_requested` outcome of a request that handed the carrier a transfer effect. */
export const TRANSFERRING = "transferring";

/**
 * P6b-1: a transfer this call asked for (its `transfer_requested` audit row with the
 * `transferring` outcome) that no later `transfer_failed` row ended. There is no handoff table:
 * the audit trail is the transfer's record.
 */
async function transferUnderWay(
	deps: ServiceDeps,
	call_id: string,
): Promise<boolean> {
	const [latest] = await deps.db
		.select({ action: auditEvents.action })
		.from(auditEvents)
		.where(
			and(
				eq(auditEvents.callId, call_id),
				or(
					and(
						eq(auditEvents.action, "transfer_requested"),
						sql`${auditEvents.data}->>'outcome' = ${TRANSFERRING}`,
					),
					eq(auditEvents.action, "transfer_failed"),
				),
			),
		)
		.orderBy(desc(auditEvents.id))
		.limit(1);
	return latest?.action === "transfer_requested";
}

/**
 * One transfer request on a call, under the call's lock. While a transfer is under way a repeat
 * (a regenerated model turn with a new tool_call_id) is `in_progress`: nothing is decided and
 * nothing is recorded, so no second dial-out. Otherwise `decide` gives the outcome and its code
 * is stored in the request's audit row.
 */
export async function requestTransfer<T extends { code: string }>(
	deps: ServiceDeps,
	input: { call_id: string; reason: string; target_configured: boolean },
	decide: (txDeps: ServiceDeps) => Promise<T>,
): Promise<{ in_progress: true } | { in_progress: false; result: T }> {
	return inTransaction(deps, async (tx, txDeps) => {
		await lockCall(tx, input.call_id);
		if (await transferUnderWay(txDeps, input.call_id))
			return { in_progress: true as const };
		const result = await decide(txDeps);
		await recordAudit(tx, {
			actor_type: "receptionist",
			action: "transfer_requested",
			call_id: input.call_id,
			data: {
				reason: input.reason,
				target_configured: input.target_configured,
				outcome: result.code,
			},
			at: txDeps.clock.now(),
		});
		return { in_progress: false as const, result };
	});
}
