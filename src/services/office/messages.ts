import { eq } from "drizzle-orm";
import { contacts, outboundMessages } from "../../db/schema.js";
import type { ServiceDeps, Tx } from "../deps.js";
import { done, type OwnerResult, refuse } from "../follow_ups/owner_common.js";

/*
 * The office's way out: a row in the local outbox, worded by code and marked approved because
 * the owner said yes to exactly this document. Nothing here sends; delivery is another part
 * of the system, off until it is configured.
 */

export const CHANNELS = ["sms", "email", "paper", "in_person"] as const;
export type Channel = (typeof CHANNELS)[number];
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
	const id = deps.ids.uuid();
	await tx
		.insert(outboundMessages)
		.values({
			id,
			contactId: row.contact_id,
			channel: row.channel,
			toAddress: row.address,
			template: row.template,
			body: row.body.slice(0, 4000),
			status: "approved",
			idempotencyKey: row.key,
			createdAt: deps.clock.now(),
		})
		.onConflictDoNothing({ target: outboundMessages.idempotencyKey });
	const [stored] = await tx
		.select({ id: outboundMessages.id })
		.from(outboundMessages)
		.where(eq(outboundMessages.idempotencyKey, row.key));
	return stored?.id ?? id;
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
