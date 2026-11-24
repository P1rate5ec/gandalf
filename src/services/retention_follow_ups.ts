import { and, eq, inArray, isNull, lt, or } from "drizzle-orm";
import {
	contactTimezones,
	followUpOutbox,
	followUpQueue,
	inboundMessages,
	messageConsents,
} from "../db/schema.js";
import type { Tx } from "./deps.js";
import { DELETED, EXPIRED } from "./retention_markers.js";

/*
 * R-21 for the follow-up engine's rows (migration 0008). An erase blanks what was said and
 * every address, and closes what was queued. The opt-out rows (message_opt_outs) keep their
 * address for good: forgetting a STOP would start the messages again (spec E-04; for the
 * owner and counsel to check). Only retention_erase.ts and retention_age.ts import this.
 */

export async function eraseFollowUps(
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
		contact.email === null ? null : contact.email.trim().toLowerCase(),
	].filter((value) => value !== null);
	const older = <T>(limit: T): T | undefined =>
		before === undefined ? undefined : limit;
	const since = before ?? now;

	await tx
		.update(inboundMessages)
		.set({ fromAddress: DELETED, fromNormal: null, body: DELETED })
		.where(
			and(
				or(
					eq(inboundMessages.contactId, contact.id),
					own.length === 0
						? undefined
						: inArray(inboundMessages.fromNormal, own),
				),
				older(lt(inboundMessages.receivedAt, since)),
			),
		);
	await tx
		.update(followUpQueue)
		.set({ state: "skipped", closedReason: "contact_erased", updatedAt: now })
		.where(
			and(
				eq(followUpQueue.contactId, contact.id),
				inArray(followUpQueue.state, ["queued", "pending_approval"]),
			),
		);
	await tx
		.update(followUpQueue)
		.set({ address: DELETED })
		.where(
			and(
				eq(followUpQueue.contactId, contact.id),
				older(lt(followUpQueue.createdAt, since)),
			),
		);
	await tx
		.update(followUpOutbox)
		.set({ toAddress: DELETED, body: DELETED })
		.where(
			and(
				eq(followUpOutbox.contactId, contact.id),
				older(lt(followUpOutbox.deliveredAt, since)),
			),
		);
	await tx
		.update(messageConsents)
		.set({ address: DELETED, revokedAt: now })
		.where(
			and(
				eq(messageConsents.contactId, contact.id),
				older(lt(messageConsents.recordedAt, since)),
			),
		);
	await tx
		.update(contactTimezones)
		.set({ timezone: DELETED })
		.where(eq(contactTimezones.contactId, contact.id));
}

/** Rows that name no contact (strangers, the owner's own alerts), by age alone. */
export async function expireContactlessFollowUps(
	tx: Tx,
	cutoff: Date,
): Promise<number> {
	const inbound = await tx
		.update(inboundMessages)
		.set({ fromAddress: EXPIRED, fromNormal: null, body: EXPIRED })
		.where(
			and(
				isNull(inboundMessages.contactId),
				lt(inboundMessages.receivedAt, cutoff),
			),
		)
		.returning({ id: inboundMessages.id });
	const outbox = await tx
		.update(followUpOutbox)
		.set({ toAddress: EXPIRED, body: EXPIRED })
		.where(
			and(
				isNull(followUpOutbox.contactId),
				lt(followUpOutbox.deliveredAt, cutoff),
			),
		)
		.returning({ id: followUpOutbox.id });
	const queue = await tx
		.update(followUpQueue)
		.set({ address: EXPIRED })
		.where(
			and(
				isNull(followUpQueue.contactId),
				inArray(followUpQueue.state, ["sent", "skipped", "dead"]),
				lt(followUpQueue.updatedAt, cutoff),
			),
		)
		.returning({ id: followUpQueue.id });
	return inbound.length + outbox.length + queue.length;
}
