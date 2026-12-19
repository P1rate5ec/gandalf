import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { blockedNumbers, calls } from "../../db/schema.js";
import { err, ok, type Result } from "../../domain/shared/result.js";
import { recordAudit } from "../audit.js";
import { inTransaction, isUuid, type ServiceDeps } from "../deps.js";
import { isBlockedNumber } from "../spam_screen.js";

/*
 * OWNER ONLY (lane leadintake, D-188): blocking and unblocking a caller's number from a call, and
 * saying a screened call is not spam. Nothing is deleted. Blocking never touches an urgent call:
 * an emergency call from a blocked number is shown, alerted and listed like any other.
 */

export type BlockError = {
	code: "not_found" | "no_number" | "urgent_call";
};

async function callOf(deps: ServiceDeps, call_id: string) {
	if (!isUuid(call_id)) return undefined;
	const [row] = await deps.db
		.select({
			id: calls.id,
			from: calls.fromE164,
			urgent: calls.urgent,
			ended: calls.endedAt,
			spam: calls.spamReason,
		})
		.from(calls)
		.where(eq(calls.id, call_id));
	return row;
}

/** What the call screen shows about spam and blocking. */
export async function callSpamView(
	deps: ServiceDeps,
	call_id: string,
): Promise<
	{ spam: string | null; blocked: boolean; can_block: boolean } | undefined
> {
	const call = await callOf(deps, call_id);
	if (call === undefined) return undefined;
	return {
		spam: call.urgent ? null : call.spam,
		blocked: await isBlockedNumber(deps.db, call.from),
		can_block: call.from !== null && !call.urgent,
	};
}

/**
 * Blocks the number this call came from: its later calls are screened as spam when they end, and
 * this call, when it has ended, is marked too. An urgent call's number cannot be blocked from it.
 */
export async function blockNumberOfCall(
	deps: ServiceDeps,
	call_id: string,
): Promise<Result<{ phone_e164: string; first: boolean }, BlockError>> {
	const call = await callOf(deps, call_id);
	if (call === undefined) return err({ code: "not_found" });
	if (call.from === null) return err({ code: "no_number" });
	if (call.urgent) return err({ code: "urgent_call" });
	const phone_e164 = call.from;
	const now = deps.clock.now();
	const first = await inTransaction(deps, async (tx, txDeps) => {
		const added = await tx
			.insert(blockedNumbers)
			.values({
				id: txDeps.ids.uuid(),
				phoneE164: phone_e164,
				callId: call.id,
				blockedAt: now,
			})
			.onConflictDoNothing()
			.returning({ id: blockedNumbers.id });
		if (added.length === 0) return false;
		if (call.ended !== null)
			await tx
				.update(calls)
				.set({ spamReason: "blocked_number" })
				.where(
					and(
						eq(calls.id, call.id),
						isNull(calls.spamReason),
						eq(calls.urgent, false),
					),
				);
		await recordAudit(tx, {
			actor_type: "owner",
			action: "number_blocked",
			entity_type: "call",
			entity_id: call.id,
			call_id: call.id,
			// The call says which number; the number itself is not copied into the audit trail.
			data: {},
			at: now,
		});
		return true;
	});
	return ok({ phone_e164, first });
}

/**
 * Unblocks the number this call came from. Its calls that were spam only because it was blocked
 * are spam no longer, so what they left shows in the lists again.
 */
export async function unblockNumberOfCall(
	deps: ServiceDeps,
	call_id: string,
): Promise<Result<{ phone_e164: string; first: boolean }, BlockError>> {
	const call = await callOf(deps, call_id);
	if (call === undefined) return err({ code: "not_found" });
	if (call.from === null) return err({ code: "no_number" });
	const phone_e164 = call.from;
	const now = deps.clock.now();
	const first = await inTransaction(deps, async (tx) => {
		const lifted = await tx
			.update(blockedNumbers)
			.set({ unblockedAt: now })
			.where(
				and(
					eq(blockedNumbers.phoneE164, phone_e164),
					isNull(blockedNumbers.unblockedAt),
				),
			)
			.returning({ id: blockedNumbers.id });
		if (lifted.length === 0) return false;
		await tx
			.update(calls)
			.set({ spamReason: null })
			.where(
				and(
					eq(calls.fromE164, phone_e164),
					eq(calls.spamReason, "blocked_number"),
				),
			);
		await recordAudit(tx, {
			actor_type: "owner",
			action: "number_unblocked",
			entity_type: "call",
			entity_id: call.id,
			call_id: call.id,
			data: {},
			at: now,
		});
		return true;
	});
	return ok({ phone_e164, first });
}

/** The owner says a screened call is not spam: the mark goes; a block on its number stays. */
export async function clearCallSpam(
	deps: ServiceDeps,
	call_id: string,
): Promise<Result<{ first: boolean }, { code: "not_found" }>> {
	const call = await callOf(deps, call_id);
	if (call === undefined) return err({ code: "not_found" });
	const now = deps.clock.now();
	const first = await inTransaction(deps, async (tx) => {
		const cleared = await tx
			.update(calls)
			.set({ spamReason: null })
			.where(and(eq(calls.id, call.id), isNotNull(calls.spamReason)))
			.returning({ id: calls.id });
		if (cleared.length === 0) return false;
		await recordAudit(tx, {
			actor_type: "owner",
			action: "call_spam_cleared",
			entity_type: "call",
			entity_id: call.id,
			call_id: call.id,
			data: { was: call.spam },
			at: now,
		});
		return true;
	});
	return ok({ first });
}
