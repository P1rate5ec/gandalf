import { and, desc, eq, gt, isNull } from "drizzle-orm";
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
import { inTransaction, lockCall, type ServiceDeps } from "./deps.js";

export interface ProposeInput {
	call_id: string;
	tool_name: string;
	payload: Record<string, unknown>;
	read_back: string;
	requires_dtmf: boolean;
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
