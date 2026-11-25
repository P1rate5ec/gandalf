import { and, eq, inArray, lt, ne, or } from "drizzle-orm";
import {
	carrierDeliveries,
	outboundApprovals,
	outboundMessages,
} from "../db/schema.js";
import type { Tx } from "./deps.js";
import { DELETED, EXPIRED } from "./retention_markers.js";

/*
 * R-21 for what really left (migration 0012). A delivery keeps its ids and its outcome and loses
 * its address; one still waiting to be tried again is closed. An approval's hash covers an
 * address and is blanked with its message. Only retention_erase.ts and retention_age.ts import
 * this, each after it blanked the messages.
 */

async function blankApprovals(tx: Tx): Promise<void> {
	const gone = tx
		.select({ id: outboundMessages.id })
		.from(outboundMessages)
		.where(inArray(outboundMessages.body, [DELETED, EXPIRED]));
	await tx
		.update(outboundApprovals)
		.set({ contentSha256: DELETED })
		.where(
			and(
				inArray(outboundApprovals.messageId, gone),
				ne(outboundApprovals.contentSha256, DELETED),
			),
		);
}

export async function eraseDeliveries(
	tx: Tx,
	contact: {
		readonly id: string;
		readonly phoneE164: string | null;
		readonly phoneOwnership: string | null;
		readonly email: string | null;
	},
	now: Date,
	before: Date | undefined,
): Promise<void> {
	/* As in eraseLocked: a merely stated number may be someone else's. */
	const own = [
		contact.phoneOwnership === "caller_id" ? contact.phoneE164 : null,
		contact.email,
		contact.email === null ? null : contact.email.trim().toLowerCase(),
	].filter((value) => value !== null);
	const theirs = or(
		eq(carrierDeliveries.contactId, contact.id),
		own.length === 0 ? undefined : inArray(carrierDeliveries.toAddress, own),
	);
	await tx
		.update(carrierDeliveries)
		.set({
			state: "blocked",
			notBefore: null,
			errorCode: "contact_erased",
			updatedAt: now,
		})
		.where(and(theirs, eq(carrierDeliveries.state, "retry")));
	await tx
		.update(carrierDeliveries)
		.set({ toAddress: DELETED })
		.where(
			and(
				theirs,
				before === undefined
					? undefined
					: lt(carrierDeliveries.createdAt, before),
			),
		);
	await blankApprovals(tx);
}

/** Every delivery by age alone, whoever it went to. */
export async function expireDeliveries(tx: Tx, cutoff: Date): Promise<number> {
	const rows = await tx
		.update(carrierDeliveries)
		.set({ toAddress: EXPIRED })
		.where(
			and(
				lt(carrierDeliveries.createdAt, cutoff),
				ne(carrierDeliveries.state, "sending"),
				ne(carrierDeliveries.toAddress, EXPIRED),
				ne(carrierDeliveries.toAddress, DELETED),
			),
		)
		.returning({ id: carrierDeliveries.id });
	await blankApprovals(tx);
	return rows.length;
}
