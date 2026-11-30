import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
import { auditEvents } from "../db/schema.js";
import { recordAudit } from "./audit.js";
import { inTransaction, lockCall, type ServiceDeps } from "./deps.js";

/** The `transfer_requested` outcome of a request that handed the carrier a transfer effect. */
export const TRANSFERRING = "transferring";

/** The `transfer_requested` outcome of a request whose decision threw: no transfer was handed over. */
export const DECISION_FAILED = "decision_failed";

/**
 * P6b-1 fix round 1: the audit action written when a turn that decided a transfer was cut
 * (BR-1) before the carrier got the transfer action, so that transfer never started.
 */
export const TRANSFER_WITHDRAWN = "transfer_withdrawn";

/** Audit actions that end a transfer under way: the carrier said it failed, or it was never handed over. */
const ENDS_A_TRANSFER = ["transfer_failed", TRANSFER_WITHDRAWN] as const;

/**
 * P6b-1: a transfer this call asked for (its `transfer_requested` audit row with the
 * `transferring` outcome) that no later `transfer_failed` row (the carrier could not connect)
 * or `transfer_withdrawn` row (its turn was cut before the carrier got it) ended. There is no
 * handoff table: the audit trail is the transfer's record.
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
					inArray(auditEvents.action, [...ENDS_A_TRANSFER]),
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
 * is stored in the request's audit row. A decision that throws still leaves the request's row
 * (outcome `decision_failed`, written after the rolled-back transaction) and the error goes on
 * to the caller of this function; no transfer is handed over.
 */
export async function requestTransfer<T extends { code: string }>(
	deps: ServiceDeps,
	input: { call_id: string; reason: string; target_configured: boolean },
	decide: (txDeps: ServiceDeps) => Promise<T>,
): Promise<{ in_progress: true } | { in_progress: false; result: T }> {
	const data = {
		reason: input.reason,
		target_configured: input.target_configured,
	};
	try {
		return await inTransaction(deps, async (tx, txDeps) => {
			await lockCall(tx, input.call_id);
			if (await transferUnderWay(txDeps, input.call_id))
				return { in_progress: true as const };
			const result = await decide(txDeps);
			await recordAudit(tx, {
				actor_type: "receptionist",
				action: "transfer_requested",
				call_id: input.call_id,
				data: { ...data, outcome: result.code },
				at: txDeps.clock.now(),
			});
			return { in_progress: false as const, result };
		});
	} catch (error) {
		try {
			await recordAudit(deps.db, {
				actor_type: "receptionist",
				action: "transfer_requested",
				call_id: input.call_id,
				data: { ...data, outcome: DECISION_FAILED },
				at: deps.clock.now(),
			});
		} catch {
			// best effort: the original error is the one that is reported
		}
		throw error;
	}
}
