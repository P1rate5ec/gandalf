import { and, eq } from "drizzle-orm";
import { pendingActions } from "../db/schema.js";
import {
	type ConfirmError,
	type ConfirmSource,
	canConfirm,
	type PendingAction,
	stablePayloadHash,
} from "../domain/confirmation/index.js";
import { canTransitionPendingAction } from "../domain/lead/index.js";
import { err, ok, type Result } from "../domain/shared/result.js";
import { recordAudit } from "./audit.js";
import { latestCallerSeq } from "./calls.js";
import {
	inTransaction,
	isUuid,
	lockCall,
	type ServiceDeps,
	ServiceError,
} from "./deps.js";

/**
 * K-06: confirm and commit in one database transaction. Nothing can be left
 * confirmed without a result; a run that loses closes the action as failed.
 */

type ActionRow = typeof pendingActions.$inferSelect;

export type ConfirmFailure = {
	code: ConfirmError["code"] | "not_found" | "call_ended";
	message: string;
};

/** Task 15 round 2 (ER-7): the end of the call began before the commit took the call's lock. */
const CALL_ENDED: ConfirmFailure = {
	code: "call_ended",
	message: "The call has ended; nothing is committed.",
};

export interface ConfirmedAction {
	action_id: string;
	tool_name: string;
	payload: Record<string, unknown>;
	confirmed_by: "voice" | "dtmf";
}

export function toDomain(row: ActionRow): PendingAction {
	return {
		id: row.id,
		call_id: row.callId,
		tool_name: row.toolName,
		payload_hash: row.payloadHash,
		read_back: row.readBack,
		status: row.status,
		issued_after_caller_seq: row.issuedAfterCallerSeq,
		expires_at: row.expiresAt,
		read_back_spoken: row.readBackSpokenAt !== null,
	};
}

const NOT_FOUND: ConfirmFailure = {
	code: "not_found",
	message: "No such pending action in this call.",
};

const actorOf = (source: ConfirmSource) =>
	source === "dtmf" ? "system" : "receptionist";

function errorClass(error: unknown): string {
	return error instanceof Error ? error.constructor.name : typeof error;
}

async function refuse(
	deps: ServiceDeps,
	call_id: string,
	action_id: string | undefined,
	failure: ConfirmFailure,
	source: ConfirmSource,
): Promise<Result<never, ConfirmFailure>> {
	await recordAudit(deps.db, {
		actor_type: actorOf(source),
		action: "action_refused",
		...(action_id !== undefined
			? { entity_type: "pending_action", entity_id: action_id }
			: {}),
		call_id,
		data: { code: failure.code, source },
		at: deps.clock.now(),
	});
	return err(failure);
}

/**
 * Locks the call, checks commit authority (domain canConfirm), confirms with one
 * guarded UPDATE, runs `run` inside a savepoint on the transaction's own handle, and
 * stores the result, all in one transaction. A throw from `run` rolls back only its
 * savepoint and becomes `onThrow(error)`; any other throw (from `onThrow`, a write, an
 * audit or `afterResult`) rolls back everything. `afterResult`, when given, runs last
 * in the same transaction, after the result is stored.
 */
export async function confirmAndRun<
	T extends { status: string; code?: string },
>(
	deps: ServiceDeps,
	input: {
		call_id: string;
		action_id: string;
		source: ConfirmSource;
		dtmf_digits?: string;
		/**
		 * ER-7: true once the session's end began. Read under the call's lock, so a commit that
		 * reaches the database after the end began never commits (the end closes the action).
		 */
		ended?: () => boolean;
	},
	run: (action: ConfirmedAction, txDeps: ServiceDeps) => Promise<T>,
	onThrow: (error: unknown) => T,
	afterResult?: (
		value: T,
		action: ConfirmedAction,
		txDeps: ServiceDeps,
	) => Promise<void>,
): Promise<Result<{ action: ConfirmedAction; value: T }, ConfirmFailure>> {
	const { call_id, action_id, source } = input;
	if (!isUuid(call_id)) return err(NOT_FOUND);
	return inTransaction(deps, async (tx, txDeps) => {
		// 1. Serialize with every other writer of this call.
		try {
			await lockCall(tx, call_id);
		} catch (error) {
			// No call row: refused before any write (an audit row needs the call).
			if (error instanceof ServiceError && error.operation === "lockCall")
				return err(NOT_FOUND);
			throw error;
		}
		if (input.ended?.() === true)
			return refuse(
				txDeps,
				call_id,
				isUuid(action_id) ? action_id : undefined,
				CALL_ENDED,
				source,
			);
		const now = txDeps.clock.now();
		// 2. The action, by id and call.
		const [row] = isUuid(action_id)
			? await tx
					.select()
					.from(pendingActions)
					.where(
						and(
							eq(pendingActions.id, action_id),
							eq(pendingActions.callId, call_id),
						),
					)
			: [];
		if (row === undefined)
			return refuse(txDeps, call_id, undefined, NOT_FOUND, source);
		// 3 and 4. Commit authority.
		const decision = canConfirm(toDomain(row), {
			latest_caller_seq: await latestCallerSeq(txDeps, call_id),
			now,
			current_payload_hash: stablePayloadHash(row.payload),
			confirmation_source: source,
			...(input.dtmf_digits !== undefined
				? { dtmf_digits: input.dtmf_digits }
				: {}),
		});
		if (!decision.ok) {
			// Ruling K: only a lapse is terminal here; closeAction alone writes `declined`.
			if (decision.error.code === "expired") {
				await tx
					.update(pendingActions)
					.set({ status: "expired", resolvedAt: now })
					.where(
						and(
							eq(pendingActions.id, row.id),
							eq(pendingActions.status, "proposed"),
						),
					);
			}
			return refuse(txDeps, call_id, row.id, decision.error, source);
		}
		// 5. Guarded: two confirmations cannot both win.
		const won = await tx
			.update(pendingActions)
			.set({ status: "confirmed", resolvedAt: now })
			.where(
				and(
					eq(pendingActions.id, row.id),
					eq(pendingActions.status, "proposed"),
				),
			)
			.returning({ id: pendingActions.id });
		if (won.length === 0) {
			return refuse(
				txDeps,
				call_id,
				row.id,
				{ code: "already_resolved", message: "Already confirmed or replaced." },
				source,
			);
		}
		const action: ConfirmedAction = {
			action_id: row.id,
			tool_name: row.toolName,
			payload: row.payload as Record<string, unknown>,
			confirmed_by: decision.value.confirmed_by,
		};
		const audit = (name: string, data: Record<string, unknown>) =>
			recordAudit(tx, {
				actor_type: actorOf(source),
				action: name,
				entity_type: "pending_action",
				entity_id: row.id,
				call_id,
				data,
				at: now,
			});
		// 6.
		await audit("action_confirmed", {
			tool_name: row.toolName,
			confirmed_by: action.confirmed_by,
		});
		// 7. Only the run is inside the savepoint.
		let value: T;
		try {
			value = await tx.transaction((sp) => run(action, { ...txDeps, db: sp }));
		} catch (error) {
			value = onThrow(error);
			await audit("action_failed", {
				tool_name: row.toolName,
				error_class: errorClass(error),
			});
		}
		// 8. The result; a run that did not succeed closes the action as failed (H3).
		const result = { status: value.status, code: value.code ?? null };
		const failed = value.status !== "ok";
		if (
			failed &&
			!canTransitionPendingAction("confirmed", "failed", "system").ok
		)
			throw new ServiceError("confirmAndRun", "confirmed to failed refused");
		const stored = await tx
			.update(pendingActions)
			.set(failed ? { result, status: "failed" } : { result })
			.where(
				and(
					eq(pendingActions.id, row.id),
					eq(pendingActions.status, "confirmed"),
				),
			)
			.returning({ id: pendingActions.id });
		if (stored.length === 0)
			throw new ServiceError("confirmAndRun", "action no longer confirmed");
		// 9.
		await audit("action_committed", {
			tool_name: row.toolName,
			status: result.status,
			code: result.code,
			confirmed_by: action.confirmed_by,
		});
		if (afterResult !== undefined) await afterResult(value, action, txDeps);
		return ok({ action, value });
	});
}
