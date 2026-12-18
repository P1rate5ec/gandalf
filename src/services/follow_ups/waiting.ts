import { asc, eq } from "drizzle-orm";
import { contacts, followUpQueue } from "../../db/schema.js";
import {
	INVOICE_TRIGGER,
	isRunnableTrigger,
	offerKindOf,
} from "../../domain/automations/run/runnable.js";
import {
	CANNOT_APPROVE,
	mayHoldCard,
} from "../../domain/delivery/card_address.js";
import { isUuid, type ServiceDeps, sqlState } from "../deps.js";
import { bodyOf, payloadShaNow } from "./assemble.js";
import { type FollowUpContext, loadContext } from "./context.js";
import { type OwnerResult, refuse, SEEN_CHANGED } from "./owner_common.js";
import { approveSend, declineSend } from "./owner_offers.js";
import type { QueueRow } from "./queue.js";
import { rebuild } from "./run.js";

/*
 * The automatic messages that wait for the owner's answer, each as it would go now: its whole
 * address, its words and its hash, worked out again from the records. An answer covers what is on
 * the screen: a yes the message the engine asked about, a no the words that stand now. The engine
 * compares once more when it sends.
 */

/** The most that are read. */
export const MAX_WAITING_FOLLOW_UPS = 200;

export interface WaitingFollowUp {
	readonly queue_id: string;
	readonly trigger_id: string;
	readonly contact_id: string | null;
	readonly recipient_name: string | null;
	readonly channel: string;
	readonly to: string | null;
	readonly body: string | null;
	/** What the engine asked about. */
	readonly payload_sha256: string | null;
	/** What is on the screen, worked out now; null where it has no words. */
	readonly shown_sha256: string | null;
	/** The two are the same, and its last moment has not passed. */
	readonly can_approve: boolean;
	readonly carries_money: boolean;
	readonly created_at: Date;
	readonly latest_at: Date | null;
}

type Now = Pick<WaitingFollowUp, "to" | "body" | "shown_sha256" | "latest_at">;
const NO_WORDS: Now = {
	to: null,
	body: null,
	shown_sha256: null,
	latest_at: null,
};

/** A value of this row that no query can read; any other failure of the database is not the row's. */
const oddValue = (error: unknown): boolean =>
	sqlState(error)?.startsWith("22") === true;

/** The row's message from its records now. One odd row has no words and stops nothing. */
async function asItIsNow(ctx: FollowUpContext, row: QueueRow): Promise<Now> {
	if (!isRunnableTrigger(row.triggerId)) return NO_WORDS;
	try {
		const built = await rebuild(ctx, row);
		if (built === undefined) return NO_WORDS;
		const { draft, to } = built;
		const shown_sha256 = payloadShaNow(ctx, draft, to);
		return {
			to: to.address,
			body:
				to.template === undefined
					? null
					: (bodyOf(ctx, draft, to.template) ?? null),
			shown_sha256,
			latest_at: draft.latest_at === null ? null : new Date(draft.latest_at),
		};
	} catch (error) {
		if (oddValue(error)) return NO_WORDS;
		throw error;
	}
}

/** As the engine reads it: at its last moment it may still go. */
const tooLate = (now: Date, latest_at: Date | null): boolean =>
	latest_at !== null && now.getTime() > latest_at.getTime();

/** Oldest first. */
export async function listWaitingFollowUps(
	deps: ServiceDeps,
): Promise<WaitingFollowUp[]> {
	const now = deps.clock.now();
	const ctx = await loadContext(deps, now);
	const rows = await deps.db
		.select({ row: followUpQueue, name: contacts.fullName })
		.from(followUpQueue)
		.leftJoin(contacts, eq(contacts.id, followUpQueue.contactId))
		.where(eq(followUpQueue.state, "pending_approval"))
		.orderBy(asc(followUpQueue.createdAt), asc(followUpQueue.id))
		.limit(MAX_WAITING_FOLLOW_UPS);
	const out: WaitingFollowUp[] = [];
	for (const { row, name } of rows) {
		const is = await asItIsNow(ctx, row);
		out.push({
			queue_id: row.id,
			trigger_id: row.triggerId,
			contact_id: row.contactId,
			recipient_name: name,
			channel: row.channel,
			...is,
			payload_sha256: row.payloadSha256,
			can_approve:
				is.shown_sha256 !== null &&
				is.shown_sha256 === row.payloadSha256 &&
				!tooLate(now, is.latest_at),
			carries_money:
				row.triggerId === INVOICE_TRIGGER ||
				offerKindOf(row.triggerId) !== undefined,
			created_at: row.createdAt,
		});
	}
	return out;
}

/** The row as it waits now, and what it would say; or why there is nothing to answer. */
async function waitingRow(
	deps: ServiceDeps,
	queue_id: string,
): Promise<OwnerResult<{ row: QueueRow; is: Now }>> {
	const missing = refuse("not_found", "There is no such message.");
	if (!isUuid(queue_id)) return missing;
	const [row] = await deps.db
		.select()
		.from(followUpQueue)
		.where(eq(followUpQueue.id, queue_id));
	if (row === undefined) return missing;
	if (row.state !== "pending_approval")
		return refuse("invalid_transition", "It is not waiting for an answer.");
	const ctx = await loadContext(deps, deps.clock.now());
	return { ok: true, value: { row, is: await asItIsNow(ctx, row) } };
}

/** The yes to a message that still is the one the engine asked about, and can still go. */
export async function approveShownFollowUp(
	deps: ServiceDeps,
	input: { queue_id: string; payload_sha256: string },
): Promise<OwnerResult<{ queue_id: string }>> {
	const { queue_id, payload_sha256 } = input;
	const found = await waitingRow(deps, queue_id);
	if (!found.ok) return found;
	const { row, is } = found.value;
	if (
		is.shown_sha256 === null ||
		is.shown_sha256 !== payload_sha256 ||
		is.shown_sha256 !== row.payloadSha256
	)
		return refuse("not_allowed", SEEN_CHANGED.message);
	if (tooLate(deps.clock.now(), is.latest_at))
		return refuse("not_allowed", "Its last moment has passed: it cannot go.");
	// m-1: no yes covers what the owner could not be shown whole.
	const [person] =
		row.contactId === null
			? []
			: await deps.db
					.select({ name: contacts.fullName })
					.from(contacts)
					.where(eq(contacts.id, row.contactId));
	if (
		mayHoldCard({ address: is.to, name: person?.name ?? null, words: is.body })
	)
		return refuse("not_allowed", CANNOT_APPROVE);
	return approveSend(deps, { queue_id, payload_sha256 });
}

/** The no to what is on the screen now; null: shown without words. */
export async function declineShownFollowUp(
	deps: ServiceDeps,
	input: { queue_id: string; shown_sha256: string | null },
): Promise<OwnerResult<{ queue_id: string }>> {
	const { queue_id, shown_sha256 } = input;
	const found = await waitingRow(deps, queue_id);
	if (!found.ok) return found;
	if (found.value.is.shown_sha256 !== shown_sha256)
		return refuse("not_allowed", SEEN_CHANGED.message);
	return declineSend(deps, { queue_id });
}
