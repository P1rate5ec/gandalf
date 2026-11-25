import { and, asc, desc, eq } from "drizzle-orm";
import { auditEvents, calls, callTurns, pendingActions } from "../db/schema.js";
import { closeAction } from "./action_close.js";
import { inTransaction, isUuid, lockCall, type ServiceDeps } from "./deps.js";
import {
	AFTER_CONFIRMED,
	detailsConfirmedOnCall,
	retireReviewTask,
} from "./details_truth.js";
import { isErasedCall } from "./erased_call.js";
import { raiseLostSlots } from "./lost_slot.js";
import { raiseIfNumberNotKept } from "./number_not_kept.js";
import type { PendingActionRow } from "./pending_actions.js";
import {
	BODY,
	DETAILS,
	FOLLOW_UP,
	holdsNoValues,
	NOT_SAVED,
	REJECTED,
	REVIEW,
	raise,
	rejectedByCaller,
	resultOf,
	settleable,
	storeUnverified,
} from "./settle_details.js";
import { raiseUnprovenVisits } from "./unproven_visit.js";

// Task 13: nothing is left hanging. Split from action_close.ts (400-line rule, fix round 1);
// the task texts and the details store are in settle_details.ts. Task bodies and audit data hold no caller data: tool names, codes, booleans and fixed text
// only. Every settle runs in one transaction under the call row lock (ruling Q), every query
// on the transaction's own deps: either all of it happens or nothing does.

/** The call's actions, latest first (`createdAt` desc, then `id` desc). */
function actionsOf(
	deps: ServiceDeps,
	call_id: string,
): Promise<PendingActionRow[]> {
	return deps.db
		.select()
		.from(pendingActions)
		.where(eq(pendingActions.callId, call_id))
		.orderBy(desc(pendingActions.createdAt), desc(pendingActions.id));
}

/**
 * Ruling P: each tool other than details whose LATEST action is closed unconfirmed (not
 * confirmed, not failed, not still proposed) raises one follow-up task naming every such
 * tool. False when there is none.
 */
async function raiseFollowUp(
	deps: ServiceDeps,
	call_id: string,
): Promise<boolean> {
	const latest = new Map<string, PendingActionRow>();
	for (const action of await actionsOf(deps, call_id))
		if (action.toolName !== DETAILS && !latest.has(action.toolName))
			latest.set(action.toolName, action);
	const tools = [...latest.values()]
		.filter(settleable)
		.map((a) => a.toolName)
		.sort();
	return (
		tools.length > 0 && raise(deps, call_id, FOLLOW_UP, BODY.follow_up(tools))
	);
}

/** One action's settle, inside the caller's transaction (re-read first). */
async function settleWithin(
	deps: ServiceDeps,
	call_id: string,
	action_id: string,
	midCall: boolean,
): Promise<{ task: boolean }> {
	const [current] = await deps.db
		.select()
		.from(pendingActions)
		.where(
			and(eq(pendingActions.id, action_id), eq(pendingActions.callId, call_id)),
		);
	if (current === undefined || !settleable(current)) return { task: false };
	if (current.toolName !== DETAILS)
		return { task: await raiseFollowUp(deps, call_id) };
	// EC-7: "nothing was stored" is said only when no details of the call were confirmed.
	const confirmedBefore = await detailsConfirmedOnCall(deps, call_id);
	if (rejectedByCaller(current))
		return {
			task:
				!midCall &&
				(await raise(
					deps,
					call_id,
					REJECTED,
					confirmedBefore ? AFTER_CONFIRMED.rejected : BODY.rejected,
				)),
		};
	if (!midCall) return { task: await storeUnverified(deps, call_id, current) };
	const result = resultOf(current);
	if (result.stored_unverified === true) return { task: true };
	if (result.no_values === true || holdsNoValues(current.payload))
		return { task: false };
	const body = confirmedBefore ? AFTER_CONFIRMED.unconfirmed : BODY.unconfirmed;
	return { task: await raise(deps, call_id, REVIEW, body) };
}

/**
 * Task 13 (R2-W2-B1, R2-W2-C3): settles one `settleable` action, idempotently, in one
 * transaction under the call lock. Another tool: the follow-up task (ruling P). Details
 * rejected by the caller: nothing stored, the rejected-details task. Other details: stored
 * unverified once with the review task. `during_call` (ruling K): details are never stored
 * mid-call; the review task says nothing was.
 */
export async function settleUnfinishedAction(
	deps: ServiceDeps,
	call_id: string,
	row: Pick<PendingActionRow, "id">,
	options: { during_call?: boolean } = {},
): Promise<{ task: boolean }> {
	if (!isUuid(call_id) || !isUuid(row.id)) return { task: false };
	return inTransaction(deps, async (tx, txDeps) => {
		await lockCall(tx, call_id);
		return settleWithin(txDeps, call_id, row.id, options.during_call === true);
	});
}

/**
 * Ruling Q mid-call (`noteLapsed`, `noteNeverHeard`): the system close, its audit and the task
 * it raises are one transaction. Returns whether this call closed the action; the caller tells
 * the model only after this resolves.
 */
export async function closeAndSettleDuringCall(
	deps: ServiceDeps,
	call_id: string,
	action_id: string,
	audit: "action_lapsed" | "read_back_never_heard",
): Promise<boolean> {
	if (!isUuid(call_id) || !isUuid(action_id)) return false;
	return inTransaction(deps, async (tx, txDeps) => {
		await lockCall(tx, call_id);
		const by = "system" as const;
		const input = { call_id, action_id, status: "expired", by, audit } as const;
		if (!(await closeAction(txDeps, input))) return false;
		await settleWithin(txDeps, call_id, action_id, true);
		return true;
	});
}

/** Addition E: the call's latest save_caller_details run was refused for its values. */
async function detailsRefusedLast(
	deps: ServiceDeps,
	call_id: string,
): Promise<boolean> {
	const runs = await deps.db
		.select({ data: auditEvents.data })
		.from(auditEvents)
		.where(
			and(
				eq(auditEvents.callId, call_id),
				eq(auditEvents.action, "tool_executed"),
			),
		)
		.orderBy(desc(auditEvents.id));
	const last = runs
		.map((r) => (r.data ?? {}) as Record<string, unknown>)
		.find((d) => d.tool_name === DETAILS);
	return last?.status === "needs_correction" && last.code !== "no_details";
}

/**
 * Task 13: every end path (call end, lost session, start-up, idle sweep); nothing commits. In
 * ONE transaction under the call lock (ruling Q):
 * 1. Every `proposed` action is `expired` by the system (`action_expired_at_call_end`).
 * 2. Ruling P: each other tool's latest action, unless confirmed or failed, is named in one
 *    follow-up task; the latest details action, unless confirmed, is settled.
 * 3. Addition E: the latest details run refused for its values raises a follow-up task.
 * 4. EC-5 (task 15 rebuild): each booking or move lost at commit, with no later confirmed
 *    action of its tool, raises one task naming its time (lost_slot.ts).
 * 5. Invariant 7: each request to move, cancel or hear about a visit that the caller could not
 *    prove raises one task for the team (unproven_visit.ts).
 * 6. Invariant 7: a phone withdrawn before it was confirmed, with none given since, raises one
 *    task (number_not_kept.ts).
 */
export async function closeUnfinishedActions(
	deps: ServiceDeps,
	call_id: string,
): Promise<{ closed: number; task: boolean }> {
	if (!isUuid(call_id)) return { closed: 0, task: false };
	return inTransaction(deps, async (tx, txDeps) => {
		await lockCall(tx, call_id);
		let closed = 0;
		for (const row of await actionsOf(txDeps, call_id)) {
			if (row.status !== "proposed") continue;
			const input = { call_id, action_id: row.id, by: "system" } as const;
			const audit = "action_expired_at_call_end" as const;
			if (await closeAction(txDeps, { ...input, status: "expired", audit }))
				closed++;
		}
		// Round 3 (ER-3, OP-21): an erased call gets its proposals closed and no task, whoever
		// closes it (replay, the start-up pass, the idle sweep, the end of the call).
		if (await isErasedCall(tx, call_id)) return { closed, task: false };
		let task = await raiseFollowUp(txDeps, call_id);
		const all = await actionsOf(txDeps, call_id);
		// EC-5: a booking or move whose time was lost at commit, with nothing later confirmed.
		task = (await raiseLostSlots(txDeps, call_id, all)) || task;
		task = (await raiseUnprovenVisits(txDeps, call_id, all)) || task;
		const details = all.find((a) => a.toolName === DETAILS);
		if (details !== undefined && details.status !== "confirmed")
			task =
				(await settleWithin(txDeps, call_id, details.id, false)).task || task;
		// EC-7: confirmed after all; the mid-call review task is made true.
		if (details?.status === "confirmed")
			await retireReviewTask(txDeps, call_id);
		if (await detailsRefusedLast(txDeps, call_id))
			task = await raise(txDeps, call_id, NOT_SAVED, BODY.not_saved);
		task = (await raiseIfNumberNotKept(txDeps, call_id)) || task;
		return { closed, task };
	});
}

/** Ruling S: when the call last did anything (its latest turn or audit row, else its start). */
async function lastActivityMs(
	deps: ServiceDeps,
	call_id: string,
	started: Date,
): Promise<number> {
	const [turn] = await deps.db
		.select({ at: callTurns.createdAt })
		.from(callTurns)
		.where(eq(callTurns.callId, call_id))
		.orderBy(desc(callTurns.createdAt))
		.limit(1);
	const [audit] = await deps.db
		.select({ at: auditEvents.at })
		.from(auditEvents)
		.where(eq(auditEvents.callId, call_id))
		.orderBy(desc(auditEvents.at))
		.limit(1);
	return Math.max(
		started.getTime(),
		turn?.at.getTime() ?? 0,
		audit?.at.getTime() ?? 0,
	);
}

/**
 * Task 13: start-up and idle sweep. Calls not in `live_call_ids` with a `proposed` action are
 * closed as at call end; an open call's row stays open for `/end`. Task 15 rebuild (EC-4): an
 * ENDED call too (a proposal that committed after the end's settle pass, or a brain that died
 * between the two writes), the same way. One brain per
 * database is assumed (ruling O). Ruling S: the periodic pass gives `idle_ms` and skips a call
 * whose last activity is younger; start-up and direct calls give none. Each call is its own
 * transaction: one failing does not stop the others, and the first failure is thrown after.
 */
export async function closeOrphanedActions(
	deps: ServiceDeps,
	live_call_ids: readonly string[],
	options: { idle_ms?: number } = {},
): Promise<{ calls: number; closed: number }> {
	const live = new Set(live_call_ids);
	const open = await deps.db
		.selectDistinct({ id: calls.id, started: calls.startedAt })
		.from(calls)
		.innerJoin(pendingActions, eq(pendingActions.callId, calls.id))
		.where(eq(pendingActions.status, "proposed"))
		.orderBy(asc(calls.id));
	const now = deps.clock.now().getTime();
	const orphans: string[] = [];
	for (const { id, started } of open) {
		if (live.has(id)) continue;
		const idle = options.idle_ms;
		if (
			idle === undefined ||
			now - (await lastActivityMs(deps, id, started)) >= idle
		)
			orphans.push(id);
	}
	let closed = 0;
	let failure: { error: unknown } | undefined;
	for (const id of orphans) {
		try {
			closed += (await closeUnfinishedActions(deps, id)).closed;
		} catch (error) {
			failure ??= { error };
		}
	}
	if (failure !== undefined) throw failure.error;
	return { calls: orphans.length, closed };
}
