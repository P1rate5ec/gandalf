import { and, desc, eq, gt, isNull } from "drizzle-orm";
import { pendingActions } from "../db/schema.js";
import {
	type ConfirmError,
	canConfirm,
	type PendingAction,
	stablePayloadHash,
	supersede,
} from "../domain/confirmation/index.js";
import { err, ok, type Result } from "../domain/shared/result.js";
import { recordAudit } from "./audit.js";
import { latestCallerSeq } from "./calls.js";
import { inTransaction, isUuid, lockCall, type ServiceDeps } from "./deps.js";

type ActionRow = typeof pendingActions.$inferSelect;

export interface ProposeInput {
	call_id: string;
	tool_name: string;
	payload: Record<string, unknown>;
	read_back: string;
	requires_dtmf: boolean;
}

function toDomain(row: ActionRow): PendingAction {
	return {
		id: row.id,
		call_id: row.callId,
		tool_name: row.toolName,
		payload_hash: row.payloadHash,
		read_back: row.readBack,
		status: row.status,
		issued_after_caller_seq: row.issuedAfterCallerSeq,
		requires_dtmf: row.requiresDtmf,
		expires_at: row.expiresAt,
		read_back_spoken: row.readBackSpokenAt !== null,
	};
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

/** Marks every still-proposed, unexpired, not-yet-spoken action of the call whose read-back is in `spoken`. */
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

/** Stores a read-back awaiting confirmation; earlier proposals of the same tool in the call are superseded. */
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
			tool_name: input.tool_name,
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
			requiresDtmf: input.requires_dtmf,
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
				requires_dtmf: input.requires_dtmf,
				superseded: replaced,
			},
			at: now,
		});
		return { action_id, expires_at };
	});
}

export type ConfirmFailure = {
	code: ConfirmError["code"] | "not_found";
	message: string;
};

export interface ConfirmedAction {
	action_id: string;
	tool_name: string;
	payload: Record<string, unknown>;
	confirmed_by: "voice" | "dtmf";
}

async function refuse(
	deps: ServiceDeps,
	call_id: string,
	action_id: string | undefined,
	failure: ConfirmFailure,
	source: string,
): Promise<Result<never, ConfirmFailure>> {
	await recordAudit(deps.db, {
		actor_type: source === "dtmf" ? "system" : "receptionist",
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

async function loadForCall(
	deps: ServiceDeps,
	call_id: string,
	action_id: string,
): Promise<ActionRow | undefined> {
	if (!isUuid(action_id)) return undefined;
	const [row] = await deps.db
		.select()
		.from(pendingActions)
		.where(
			and(eq(pendingActions.id, action_id), eq(pendingActions.callId, call_id)),
		);
	return row;
}

/**
 * Commit authority check (domain canConfirm) and a single guarded UPDATE, so two
 * concurrent confirmations cannot both win. Returns the payload for the tool's commit.
 */
export async function confirm(
	deps: ServiceDeps,
	input: {
		call_id: string;
		action_id: string;
		source: "model" | "dtmf";
		dtmf_digits?: string;
	},
): Promise<Result<ConfirmedAction, ConfirmFailure>> {
	const row = await loadForCall(deps, input.call_id, input.action_id);
	if (row === undefined) {
		return refuse(
			deps,
			input.call_id,
			undefined,
			{ code: "not_found", message: "No such pending action in this call." },
			input.source,
		);
	}
	const now = deps.clock.now();
	const decision = canConfirm(toDomain(row), {
		latest_caller_seq: await latestCallerSeq(deps, input.call_id),
		now,
		current_payload_hash: stablePayloadHash(row.payload),
		confirmation_source: input.source,
		...(input.dtmf_digits !== undefined
			? { dtmf_digits: input.dtmf_digits }
			: {}),
	});
	if (!decision.ok) {
		const terminal =
			decision.error.code === "expired"
				? "expired"
				: decision.error.code === "dtmf_declined"
					? "cancelled"
					: null;
		if (terminal !== null) {
			await deps.db
				.update(pendingActions)
				.set({ status: terminal, resolvedAt: now })
				.where(
					and(
						eq(pendingActions.id, row.id),
						eq(pendingActions.status, "proposed"),
					),
				);
		}
		return refuse(deps, input.call_id, row.id, decision.error, input.source);
	}
	const won = await inTransaction(deps, async (tx) => {
		const updated = await tx
			.update(pendingActions)
			.set({ status: "confirmed", resolvedAt: now })
			.where(
				and(
					eq(pendingActions.id, row.id),
					eq(pendingActions.status, "proposed"),
				),
			)
			.returning({ id: pendingActions.id });
		if (updated.length === 0) return false;
		await recordAudit(tx, {
			actor_type: input.source === "dtmf" ? "system" : "receptionist",
			action: "action_confirmed",
			entity_type: "pending_action",
			entity_id: row.id,
			call_id: input.call_id,
			data: {
				tool_name: row.toolName,
				confirmed_by: decision.value.confirmed_by,
			},
			at: now,
		});
		return true;
	});
	if (!won) {
		return refuse(
			deps,
			input.call_id,
			row.id,
			{ code: "already_resolved", message: "Already confirmed or replaced." },
			input.source,
		);
	}
	return ok({
		action_id: row.id,
		tool_name: row.toolName,
		payload: row.payload as Record<string, unknown>,
		confirmed_by: decision.value.confirmed_by,
	});
}

/** Stores the commit outcome on the action (for the inspection UI). */
export async function recordActionResult(
	deps: ServiceDeps,
	action_id: string,
	result: Record<string, unknown>,
): Promise<void> {
	await deps.db
		.update(pendingActions)
		.set({ result })
		.where(eq(pendingActions.id, action_id));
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

/** Keypad 2: the caller wants to change the details. Goes through canConfirm so ordering and expiry hold. */
export async function declineByDtmf(
	deps: ServiceDeps,
	input: { call_id: string; action_id: string },
): Promise<Result<{ action_id: string }, ConfirmFailure>> {
	const result = await confirm(deps, {
		...input,
		source: "dtmf",
		dtmf_digits: "2",
	});
	if (result.ok) {
		// Unreachable by construction: digit 2 never confirms.
		return err({ code: "dtmf_invalid", message: "Digit 2 cannot confirm." });
	}
	return result.error.code === "dtmf_declined"
		? ok({ action_id: input.action_id })
		: result;
}
