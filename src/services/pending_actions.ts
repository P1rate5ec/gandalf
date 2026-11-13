import {
	and,
	desc,
	eq,
	gt,
	inArray,
	isNotNull,
	isNull,
	lte,
} from "drizzle-orm";
import { pendingActions } from "../db/schema.js";
import { stablePayloadHash, supersede } from "../domain/confirmation/index.js";
import { err, ok, type Result } from "../domain/shared/result.js";
import {
	type ConfirmFailure,
	confirmAndRun,
	toDomain,
} from "./action_commit.js";
import { recordAudit } from "./audit.js";
import { latestCallerSeq } from "./calls.js";
import { inTransaction, isUuid, lockCall, type ServiceDeps } from "./deps.js";

export interface ProposeInput {
	call_id: string;
	tool_name: string;
	payload: Record<string, unknown>;
	read_back: string;
}

/**
 * Comparable form of spoken text: NFKC, lower case, every run of characters that is
 * not a letter or digit collapsed to one space. Punctuation, case and spacing that
 * speech synthesis or a transport may change do not matter; words and digits do.
 */
export function normalizeSpokenText(text: string): string {
	return text
		.normalize("NFKC")
		.toLowerCase()
		.replace(/[^\p{L}\p{N}]+/gu, " ")
		.trim();
}

/**
 * R-05 extended (security T-04, M-2). A read-back counts as SPOKEN when the text the
 * transport reports as actually played for one assistant turn contains the whole
 * stored read-back, word for word after normalizeSpokenText, as one contiguous run.
 * An interruption before the read-back finished therefore leaves it unspoken (the
 * reported text stops inside it); an interruption after it finished does not. A
 * paraphrase by the model does not count. On marking, the caller-turn ordering point
 * moves to now, so the confirming answer must come after the caller heard it.
 */
export function readBackWasSpoken(read_back: string, spoken: string): boolean {
	const needle = normalizeSpokenText(read_back);
	if (needle === "") return false;
	return ` ${normalizeSpokenText(spoken)} `.includes(` ${needle} `);
}

/** Marks every still-proposed, unexpired, not-yet-spoken action of the call whose read-back is in `spoken`; returns the ids it marked. */
export async function noteReadBackSpoken(
	deps: ServiceDeps,
	input: { call_id: string; turn_row_id: string | null; spoken_text: string },
): Promise<string[]> {
	const now = deps.clock.now();
	return inTransaction(deps, async (tx, txDeps) => {
		await lockCall(tx, input.call_id);
		const waiting = await tx
			.select()
			.from(pendingActions)
			.where(
				and(
					eq(pendingActions.callId, input.call_id),
					eq(pendingActions.status, "proposed"),
					isNull(pendingActions.readBackSpokenAt),
					gt(pendingActions.expiresAt, now),
				),
			);
		const marked: string[] = [];
		const callerSeq = await latestCallerSeq(txDeps, input.call_id);
		for (const row of waiting) {
			if (!readBackWasSpoken(row.readBack, input.spoken_text)) continue;
			await tx
				.update(pendingActions)
				.set({
					readBackSpokenAt: now,
					readBackTurnId: input.turn_row_id,
					issuedAfterCallerSeq: Math.max(row.issuedAfterCallerSeq, callerSeq),
				})
				.where(eq(pendingActions.id, row.id));
			await recordAudit(tx, {
				actor_type: "system",
				action: "read_back_spoken",
				entity_type: "pending_action",
				entity_id: row.id,
				call_id: input.call_id,
				data: { tool_name: row.toolName },
				at: now,
			});
			marked.push(row.id);
		}
		return marked;
	});
}

/**
 * Task 9 (R2-W2-C12): a shorter later report for a turn withdraws the hearings that turn
 * made. Of `action_ids` (the ids that turn's reports marked), every action still proposed,
 * heard by that very turn (`turn_row_id`), whose read-back is no longer inside
 * `spoken_text`, goes back to unheard. A hearing made by another turn stands. Returns the
 * ids withdrawn.
 */
export async function withdrawReadBackSpoken(
	deps: ServiceDeps,
	input: {
		call_id: string;
		turn_row_id: string;
		action_ids: readonly string[];
		spoken_text: string;
	},
): Promise<string[]> {
	if (input.action_ids.length === 0) return [];
	const now = deps.clock.now();
	return inTransaction(deps, async (tx) => {
		await lockCall(tx, input.call_id);
		const heard = await tx
			.select()
			.from(pendingActions)
			.where(
				and(
					inArray(pendingActions.id, [...input.action_ids]),
					eq(pendingActions.callId, input.call_id),
					eq(pendingActions.status, "proposed"),
					isNotNull(pendingActions.readBackSpokenAt),
					eq(pendingActions.readBackTurnId, input.turn_row_id),
				),
			)
			.orderBy(desc(pendingActions.id));
		const withdrawn: string[] = [];
		for (const row of heard) {
			if (readBackWasSpoken(row.readBack, input.spoken_text)) continue;
			await tx
				.update(pendingActions)
				.set({ readBackSpokenAt: null, readBackTurnId: null })
				.where(eq(pendingActions.id, row.id));
			await recordAudit(tx, {
				actor_type: "system",
				action: "read_back_spoken_withdrawn",
				entity_type: "pending_action",
				entity_id: row.id,
				call_id: input.call_id,
				data: { tool_name: row.toolName },
				at: now,
			});
			withdrawn.push(row.id);
		}
		return withdrawn;
	});
}

/**
 * Stores a read-back awaiting confirmation. Every proposed action of the call is
 * superseded, whatever its tool: a call holds at most one pending action.
 */
export async function propose(
	deps: ServiceDeps,
	input: ProposeInput,
): Promise<{ action_id: string; expires_at: Date }> {
	const now = deps.clock.now();
	// Hash what the database will hand back (JSON), so a round trip never looks like drift.
	const payload = JSON.parse(JSON.stringify(input.payload)) as Record<
		string,
		unknown
	>;
	return inTransaction(deps, async (tx, txDeps) => {
		await lockCall(tx, input.call_id);
		const existing = await tx
			.select()
			.from(pendingActions)
			.where(
				and(
					eq(pendingActions.callId, input.call_id),
					eq(pendingActions.status, "proposed"),
				),
			);
		const replaced = supersede(existing.map(toDomain), {
			call_id: input.call_id,
		});
		for (const id of replaced) {
			await tx
				.update(pendingActions)
				.set({ status: "superseded", resolvedAt: now })
				.where(
					and(eq(pendingActions.id, id), eq(pendingActions.status, "proposed")),
				);
		}
		const action_id = txDeps.ids.uuid();
		const expires_at = new Date(
			now.getTime() + deps.config.limits.pending_action_ttl_seconds * 1000,
		);
		await tx.insert(pendingActions).values({
			id: action_id,
			callId: input.call_id,
			toolName: input.tool_name,
			payload,
			payloadHash: stablePayloadHash(payload),
			readBack: input.read_back,
			status: "proposed",
			issuedAfterCallerSeq: await latestCallerSeq(txDeps, input.call_id),
			expiresAt: expires_at,
			createdAt: now,
		});
		await recordAudit(tx, {
			actor_type: "receptionist",
			action: "action_proposed",
			entity_type: "pending_action",
			entity_id: action_id,
			call_id: input.call_id,
			data: {
				tool_name: input.tool_name,
				superseded: replaced,
			},
			at: now,
		});
		return { action_id, expires_at };
	});
}

/** The newest still-proposed action of the call: what a keypad digit applies to. */
export async function latestProposed(
	deps: ServiceDeps,
	call_id: string,
): Promise<{ id: string; tool_name: string } | undefined> {
	const [row] = await deps.db
		.select({ id: pendingActions.id, tool_name: pendingActions.toolName })
		.from(pendingActions)
		.where(
			and(
				eq(pendingActions.callId, call_id),
				eq(pendingActions.status, "proposed"),
			),
		)
		.orderBy(desc(pendingActions.createdAt), desc(pendingActions.id))
		.limit(1);
	return row;
}

export type PendingActionRow = typeof pendingActions.$inferSelect;

/** The call's newest pending action (proposed, unexpired); ties on createdAt fall to id. */
export async function pendingActionOf(
	deps: ServiceDeps,
	call_id: string,
): Promise<PendingActionRow | undefined> {
	return newestPending(deps, call_id, false);
}

/** The call's newest pending action whose read-back the caller has heard. */
export async function latestHeard(
	deps: ServiceDeps,
	call_id: string,
): Promise<PendingActionRow | undefined> {
	return newestPending(deps, call_id, true);
}

async function newestPending(
	deps: ServiceDeps,
	call_id: string,
	heard: boolean,
): Promise<PendingActionRow | undefined> {
	const [row] = await deps.db
		.select()
		.from(pendingActions)
		.where(
			and(
				eq(pendingActions.callId, call_id),
				eq(pendingActions.status, "proposed"),
				gt(pendingActions.expiresAt, deps.clock.now()),
				heard ? isNotNull(pendingActions.readBackSpokenAt) : undefined,
			),
		)
		.orderBy(desc(pendingActions.createdAt), desc(pendingActions.id))
		.limit(1);
	return row;
}

/**
 * Task 11 (R2-W2-C2): a code prompt gives the caller a fresh TTL to answer. A guarded update:
 * only this call's action, still proposed and not yet expired, gets
 * `expires_at = now + pending_action_ttl_seconds`. Returns false, changing nothing, otherwise
 * (a lapsed action stays lapsed).
 */
export async function refreshExpiry(
	deps: ServiceDeps,
	call_id: string,
	action_id: string,
): Promise<boolean> {
	if (!isUuid(call_id) || !isUuid(action_id)) return false;
	const now = deps.clock.now();
	const refreshed = await deps.db
		.update(pendingActions)
		.set({
			expiresAt: new Date(
				now.getTime() + deps.config.limits.pending_action_ttl_seconds * 1000,
			),
		})
		.where(
			and(
				eq(pendingActions.id, action_id),
				eq(pendingActions.callId, call_id),
				eq(pendingActions.status, "proposed"),
				gt(pendingActions.expiresAt, now),
			),
		)
		.returning({ id: pendingActions.id });
	return refreshed.length > 0;
}

/** Task 11: the call's actions still `proposed` whose read-back has lapsed (`expiresAt <= now`). */
export async function lapsedActionsOf(
	deps: ServiceDeps,
	call_id: string,
): Promise<{ id: string; tool_name: string }[]> {
	return deps.db
		.select({ id: pendingActions.id, tool_name: pendingActions.toolName })
		.from(pendingActions)
		.where(
			and(
				eq(pendingActions.callId, call_id),
				eq(pendingActions.status, "proposed"),
				lte(pendingActions.expiresAt, deps.clock.now()),
			),
		)
		.orderBy(desc(pendingActions.createdAt), desc(pendingActions.id));
}

/** Keypad 2: the caller wants to change the details. Goes through canConfirm so ordering and expiry hold. */
export async function declineByDtmf(
	deps: ServiceDeps,
	input: { call_id: string; action_id: string },
): Promise<Result<{ action_id: string }, ConfirmFailure>> {
	const result = await confirmAndRun(
		deps,
		{ ...input, source: "dtmf", dtmf_digits: "2" },
		// Never called: digit 2 never confirms.
		async () => ({ status: "error", code: "dtmf_invalid" }),
		() => ({ status: "error", code: "internal" }),
	);
	if (result.ok) {
		// Unreachable by construction: digit 2 never confirms.
		return err({ code: "dtmf_invalid", message: "Digit 2 cannot confirm." });
	}
	return result.error.code === "dtmf_declined"
		? ok({ action_id: input.action_id })
		: result;
}
