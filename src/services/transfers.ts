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
 * P6b-1 round 2 (P6b-1c): the outcome written on a request's row when its step failed and no
 * decision was made: the call lock (`lock_failed`), or the guard query (`guard_failed`).
 */
export const LOCK_FAILED = "lock_failed";
export const GUARD_FAILED = "guard_failed";

/**
 * P6b-1: a transfer this call asked for (its `transfer_requested` audit row with the
 * `transferring` outcome) that no later `transfer_failed` row (the carrier could not connect)
 * or `transfer_withdrawn` row (its turn was cut before the carrier got it) ended. There is no
 * handoff table: the audit trail is the transfer's record.
 *
 * P6b-1c: `withdrawn` holds the request rows the asking session itself withdrew (its turn was
 * cut before the carrier got the transfer). The session knows that locally even when its
 * `transfer_withdrawn` row could not be written, so such a row is not under way for it. Any
 * other session of the call has no such knowledge and still sees the row as under way.
 */
async function transferUnderWay(
	deps: ServiceDeps,
	call_id: string,
	withdrawn: ReadonlySet<number>,
): Promise<boolean> {
	const [latest] = await deps.db
		.select({ id: auditEvents.id, action: auditEvents.action })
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
	return latest?.action === "transfer_requested" && !withdrawn.has(latest.id);
}

/** Which step of a request failed; decides the outcome its row is written with. */
type Step = "lock" | "guard" | "decision";

const FAILED_OUTCOME: Record<Step, string> = {
	lock: LOCK_FAILED,
	guard: GUARD_FAILED,
	decision: DECISION_FAILED,
};

/**
 * One transfer request on a call, under the call's lock. While a transfer is under way a repeat
 * (a regenerated model turn with a new tool_call_id) is `in_progress`: nothing is decided and
 * nothing is recorded, so no second dial-out. Otherwise `decide` gives the outcome and its code
 * is stored in the request's audit row, whose id is returned (`request_id`). A step that throws
 * still leaves the request's row, written after the rolled-back transaction, and the error goes
 * on to the caller of this function; no transfer is handed over. The row's outcome names the
 * step: `lock_failed` (the call lock), `guard_failed` (the under-way query; nothing decided) or
 * `decision_failed` (the decision, or storing its outcome).
 *
 * `withdrawn`: the asking session's own withdrawn request rows (see transferUnderWay).
 */
export async function requestTransfer<T extends { code: string }>(
	deps: ServiceDeps,
	input: { call_id: string; reason: string; target_configured: boolean },
	decide: (txDeps: ServiceDeps) => Promise<T>,
	withdrawn: ReadonlySet<number> = new Set(),
): Promise<
	{ in_progress: true } | { in_progress: false; result: T; request_id: number }
> {
	const data = {
		reason: input.reason,
		target_configured: input.target_configured,
	};
	let step: Step = "lock";
	try {
		return await inTransaction(deps, async (tx, txDeps) => {
			await lockCall(tx, input.call_id);
			step = "guard";
			if (await transferUnderWay(txDeps, input.call_id, withdrawn))
				return { in_progress: true as const };
			step = "decision";
			const result = await decide(txDeps);
			const [row] = await tx
				.insert(auditEvents)
				.values({
					at: txDeps.clock.now(),
					actorType: "receptionist",
					action: "transfer_requested",
					callId: input.call_id,
					data: { ...data, outcome: result.code },
				})
				.returning({ id: auditEvents.id });
			if (row === undefined)
				throw new Error("the transfer request row was not written");
			return { in_progress: false as const, result, request_id: row.id };
		});
	} catch (error) {
		try {
			await recordAudit(deps.db, {
				actor_type: "receptionist",
				action: "transfer_requested",
				call_id: input.call_id,
				data: { ...data, outcome: FAILED_OUTCOME[step] },
				at: deps.clock.now(),
			});
		} catch {
			// best effort: the original error is the one that is reported
		}
		throw error;
	}
}
