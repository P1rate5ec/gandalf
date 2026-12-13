import { and, eq, inArray, isNull } from "drizzle-orm";
import { contacts, outboundMessages } from "../../db/schema.js";
import type { ServiceDeps, Tx } from "../deps.js";
import { done, type OwnerResult, refuse } from "../follow_ups/owner_common.js";

/*
 * The office's way out: a row in the local outbox, worded by code, that waits for the owner's
 * yes to its exact words and address (services/owner/outbound_approval.ts, the one release).
 * Nothing here sends; delivery is another part of the system, off until it is configured.
 */

export const CHANNELS = ["sms", "email", "paper", "in_person"] as const;
export type Channel = (typeof CHANNELS)[number];
/** Those that go through the outbox; the others are the owner's own act. */
export const WRITTEN_CHANNELS = ["sms", "email"] as const;
export const isWritten = (channel: Channel): channel is "sms" | "email" =>
	channel === "sms" || channel === "email";

async function put(
	tx: Tx,
	deps: ServiceDeps,
	row: {
		contact_id: string | null;
		channel: "sms" | "email";
		address: string;
		template: string;
		body: string;
		key: string;
	},
): Promise<string> {
	/* One row each time: the document, locked by the caller, keeps it to one that waits. */
	const id = deps.ids.uuid();
	// The owner's style, where his side gave one (D-155): the words he is shown are these.
	const body =
		deps.style_drafts === undefined
			? row.body
			: await deps.style_drafts(tx, {
					body: row.body,
					channel: row.channel,
					contact_id: row.contact_id,
				});
	await tx.insert(outboundMessages).values({
		id,
		contactId: row.contact_id,
		channel: row.channel,
		toAddress: row.address,
		template: row.template,
		body: body.slice(0, 4000),
		status: "pending_approval",
		idempotencyKey: `${row.key}:${id}`,
		createdAt: deps.clock.now(),
	});
	return id;
}

/** Takes back a message that has not left: it can no longer be released or delivered. */
export async function withdrawMessage(
	tx: Tx,
	message_id: string | null,
): Promise<void> {
	if (message_id === null) return;
	await tx
		.update(outboundMessages)
		.set({ status: "cancelled" })
		.where(
			and(
				eq(outboundMessages.id, message_id),
				inArray(outboundMessages.status, ["pending_approval", "approved"]),
				isNull(outboundMessages.sentAt),
			),
		);
}

/** null for paper or in person: the owner hands it over. */
export async function messageToContact(
	tx: Tx,
	deps: ServiceDeps,
	input: {
		contact_id: string;
		channel: Channel;
		template: string;
		body: string;
		key: string;
	},
): Promise<OwnerResult<string | null>> {
	const [contact] = await tx
		.select({
			phone: contacts.phoneE164,
			email: contacts.email,
			deletedAt: contacts.deletedAt,
		})
		.from(contacts)
		.where(eq(contacts.id, input.contact_id));
	if (contact === undefined || contact.deletedAt !== null)
		return refuse("not_found", "There is no such contact.");
	const { channel } = input;
	if (!isWritten(channel)) return done(null);
	const address = channel === "sms" ? contact.phone : contact.email;
	if (address === null)
		return refuse(
			"not_allowed",
			channel === "sms"
				? "The contact has no phone number."
				: "The contact has no email address.",
		);
	return done(await put(tx, deps, { ...input, channel, address }));
}

export async function messageToSupplier(
	tx: Tx,
	deps: ServiceDeps,
	input: {
		supplier: {
			contactId: string | null;
			phoneE164: string | null;
			email: string | null;
		};
		channel: Channel;
		template: string;
		body: string;
		key: string;
	},
): Promise<OwnerResult<string | null>> {
	const { channel, supplier } = input;
	if (!isWritten(channel)) return done(null);
	const address = channel === "sms" ? supplier.phoneE164 : supplier.email;
	if (address === null)
		return refuse(
			"not_allowed",
			channel === "sms"
				? "The supplier has no phone number."
				: "The supplier has no email address.",
		);
	return done(
		await put(tx, deps, {
			...input,
			channel,
			address,
			contact_id: supplier.contactId,
		}),
	);
}
