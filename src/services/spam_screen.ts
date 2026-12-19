import { and, eq, isNull, type SQL, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { blockedNumbers, calls } from "../db/schema.js";
import type { EmergencyLexicon } from "../domain/safety/index.js";
import {
	SCREENED_CALL_TASKS,
	type SpamReason,
	screenForSpam,
} from "../domain/spam/index.js";
import { recordAudit } from "./audit.js";
import { type DbOrTx, inTransaction, type ServiceDeps } from "./deps.js";

/*
 * Screening an ended call as spam (lane leadintake, D-188). Used by the receptionist when a call
 * ends; reads the owner's blocked numbers and writes only the call's own `spam_reason` and one
 * audit row. Nothing is deleted or hung up on: the call was answered like any other, and its
 * records stay. Lists leave a spam call's leads and tasks out (`notOfSpamCall`).
 */

/** True for a row whose call (by `callId`) is not a spam call; an urgent call never is one. */
export const notOfSpamCall = (callId: AnyPgColumn): SQL =>
	sql`not exists (select 1 from ${calls} spam_c where spam_c.id = ${callId} and spam_c.spam_reason is not null and not spam_c.urgent)`;

/** Whether the owner has this caller ID blocked now. */
export async function isBlockedNumber(
	db: DbOrTx,
	phone_e164: string | null,
): Promise<boolean> {
	if (phone_e164 === null) return false;
	const [row] = await db
		.select({ id: blockedNumbers.id })
		.from(blockedNumbers)
		.where(
			and(
				eq(blockedNumbers.phoneE164, phone_e164),
				isNull(blockedNumbers.unblockedAt),
			),
		)
		.limit(1);
	return row !== undefined;
}

/**
 * Earlier calls from this number in the window that left nothing, as `left_nothing` is for the call
 * itself (FL-414): no contact, lead, visit, task or product request. The review tasks made only
 * after a call was screened (SCREENED_CALL_TASKS) are not something the caller left.
 */
async function earlierEmptyCalls(
	deps: ServiceDeps,
	call_id: string,
	from_e164: string,
	hours: number,
): Promise<number> {
	const since = new Date(deps.clock.now().getTime() - hours * 3_600_000);
	const result = await deps.db.execute(
		sql`select count(*) as n from calls c
			where c.from_e164 = ${from_e164} and c.id <> ${call_id}
				and c.started_at >= ${since.toISOString()}::timestamptz
				and c.direction = 'inbound' and c.contact_id is null and not c.urgent
				and not exists (select 1 from leads l where l.call_id = c.id)
				and not exists (select 1 from appointments a where a.created_by_call_id = c.id)
				and not exists (select 1 from product_requests p where p.call_id = c.id)
				and not exists (select 1 from tasks t where t.call_id = c.id
					and (t.kind::text, t.title) not in ((${SCREENED_CALL_TASKS[0].kind}, ${SCREENED_CALL_TASKS[0].title}), (${SCREENED_CALL_TASKS[1].kind}, ${SCREENED_CALL_TASKS[1].title})))`,
	);
	const n = Number(result.rows[0]?.n ?? 0);
	return Number.isSafeInteger(n) ? n : 0;
}

export interface CallToScreen {
	readonly call_id: string;
	readonly caller_texts: readonly string[];
	readonly lexicon: EmergencyLexicon;
	readonly urgent: boolean;
	readonly emergency_delivered: boolean;
	readonly asked_for_human: boolean;
	/** Nothing was recorded for the call and it has no contact. */
	readonly left_nothing: boolean;
}

/**
 * The reason this call is spam, or undefined. Reads only; `markCallSpam` writes. Off
 * (`spam.screening: false`) screens nothing. Reads the stored call: its caller ID and whether it is
 * urgent there too.
 */
export async function screenCall(
	deps: ServiceDeps,
	input: CallToScreen,
): Promise<SpamReason | undefined> {
	const settings = deps.config.spam;
	if (!settings.screening) return undefined;
	const [call] = await deps.db
		.select({
			from: calls.fromE164,
			urgent: calls.urgent,
			direction: calls.direction,
		})
		.from(calls)
		.where(eq(calls.id, input.call_id));
	if (call === undefined || call.direction !== "inbound") return undefined;
	const urgent = input.urgent || call.urgent;
	// The cheap answer first: an emergency is never looked at further.
	if (urgent || input.emergency_delivered) return undefined;
	const blocked = await isBlockedNumber(deps.db, call.from);
	const earlier =
		call.from === null || !input.left_nothing
			? 0
			: await earlierEmptyCalls(
					deps,
					input.call_id,
					call.from,
					settings.repeat_window_hours,
				);
	return screenForSpam({
		caller_texts: input.caller_texts,
		lexicon: input.lexicon,
		urgent,
		emergency_delivered: input.emergency_delivered,
		blocked,
		left_nothing: input.left_nothing,
		asked_for_human: input.asked_for_human,
		earlier_empty_calls: earlier,
		repeat_calls: settings.repeat_calls,
		extra_phrases: settings.phrases,
	});
}

/** Marks a call that is not urgent as spam, once; true when this call was marked by it. */
export async function markCallSpam(
	deps: ServiceDeps,
	call_id: string,
	reason: SpamReason,
	actor: "system" | "owner" = "system",
): Promise<boolean> {
	const now = deps.clock.now();
	return inTransaction(deps, async (tx) => {
		const marked = await tx
			.update(calls)
			.set({ spamReason: reason })
			.where(
				and(
					eq(calls.id, call_id),
					isNull(calls.spamReason),
					eq(calls.urgent, false),
				),
			)
			.returning({ id: calls.id });
		if (marked.length === 0) return false;
		await recordAudit(tx, {
			actor_type: actor,
			action: "call_marked_spam",
			entity_type: "call",
			entity_id: call_id,
			call_id,
			data: { reason },
			at: now,
		});
		return true;
	});
}
