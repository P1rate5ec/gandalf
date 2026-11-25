import { and, eq, inArray, isNotNull, isNull, lt, ne, or } from "drizzle-orm";
import {
	buyLeads,
	outboundMessages,
	resaleConversations,
	resaleMessages,
	stockItems,
	stockPurchases,
} from "../db/schema.js";
import type { Tx } from "./deps.js";
import { DELETED, EXPIRED } from "./retention_markers.js";

/*
 * R-21 for the resale desk's rows. A sale, a purchase, a movement and an offer event hold ids,
 * amounts and codes only and are kept; what a person said, their address and where a thing was
 * bought from are blanked. Reads the schema only: the desk's services are owner code, this is
 * not. Only retention_erase.ts and retention_age.ts import this.
 */

async function blankConversations(
	tx: Tx,
	ids: readonly string[],
	marker: string,
	now: Date,
): Promise<void> {
	if (ids.length === 0) return;
	await tx
		.update(resaleConversations)
		.set({ address: marker, status: "closed", updatedAt: now })
		.where(inArray(resaleConversations.id, [...ids]));
	const said = await tx
		.update(resaleMessages)
		.set({ body: marker })
		.where(inArray(resaleMessages.conversationId, [...ids]))
		.returning({ out: resaleMessages.outboundMessageId });
	const drafts = said.flatMap((row) => (row.out === null ? [] : [row.out]));
	if (drafts.length > 0) {
		await tx
			.update(outboundMessages)
			.set({ status: "cancelled" })
			.where(
				and(
					inArray(outboundMessages.id, drafts),
					eq(outboundMessages.status, "pending_approval"),
				),
			);
		await tx
			.update(outboundMessages)
			.set({ toAddress: marker, body: marker })
			.where(inArray(outboundMessages.id, drafts));
	}
}

async function blankLeads(
	tx: Tx,
	ids: readonly string[],
	marker: string,
	now: Date,
): Promise<void> {
	if (ids.length === 0) return;
	await tx
		.update(buyLeads)
		.set({ description: marker, counterDraft: null, updatedAt: now })
		.where(inArray(buyLeads.id, [...ids]));
	const bought = await tx
		.select({ item: stockPurchases.itemId })
		.from(stockPurchases)
		.where(inArray(stockPurchases.buyLeadId, [...ids]));
	if (bought.length > 0)
		await tx
			.update(stockItems)
			.set({ ownerWords: marker, provenance: marker, proposal: null })
			.where(
				inArray(
					stockItems.id,
					bought.map((row) => row.item),
				),
			);
}

export async function eraseResale(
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
	/* As in eraseFollowUps: a merely stated number may be someone else's. */
	const own = [
		contact.phoneOwnership === "caller_id" ? contact.phoneE164 : null,
		contact.email === null ? null : contact.email.trim().toLowerCase(),
	].filter((value) => value !== null);
	const conversations = await tx
		.select({ id: resaleConversations.id })
		.from(resaleConversations)
		.where(
			and(
				or(
					eq(resaleConversations.contactId, contact.id),
					own.length === 0
						? undefined
						: inArray(resaleConversations.address, own),
				),
				before === undefined
					? undefined
					: lt(resaleConversations.updatedAt, before),
			),
		);
	await blankConversations(
		tx,
		conversations.map((row) => row.id),
		DELETED,
		now,
	);
	const leads = await tx
		.select({ id: buyLeads.id })
		.from(buyLeads)
		.where(
			and(
				eq(buyLeads.contactId, contact.id),
				before === undefined ? undefined : lt(buyLeads.updatedAt, before),
			),
		);
	await blankLeads(
		tx,
		leads.map((row) => row.id),
		DELETED,
		now,
	);
}

/** Rows that name no contact, by age alone; an open buy lead or an unsold thing is kept. */
export async function expireContactlessResale(
	tx: Tx,
	cutoff: Date,
	now: Date,
): Promise<void> {
	const conversations = await tx
		.select({ id: resaleConversations.id })
		.from(resaleConversations)
		.where(
			and(
				isNull(resaleConversations.contactId),
				lt(resaleConversations.updatedAt, cutoff),
				or(
					isNull(resaleConversations.address),
					ne(resaleConversations.address, EXPIRED),
				),
			),
		);
	await blankConversations(
		tx,
		conversations.map((row) => row.id),
		EXPIRED,
		now,
	);
	const leads = await tx
		.select({ id: buyLeads.id })
		.from(buyLeads)
		.where(
			and(
				isNull(buyLeads.contactId),
				ne(buyLeads.status, "open"),
				lt(buyLeads.updatedAt, cutoff),
				or(isNull(buyLeads.description), ne(buyLeads.description, EXPIRED)),
			),
		);
	await blankLeads(
		tx,
		leads.map((row) => row.id),
		EXPIRED,
		now,
	);
	await tx
		.update(stockItems)
		.set({ ownerWords: EXPIRED, provenance: EXPIRED, proposal: null })
		.where(
			and(
				inArray(stockItems.state, ["sold", "written_off"]),
				lt(stockItems.updatedAt, cutoff),
				or(
					and(
						isNotNull(stockItems.ownerWords),
						ne(stockItems.ownerWords, EXPIRED),
					),
					and(
						isNotNull(stockItems.provenance),
						ne(stockItems.provenance, EXPIRED),
					),
				),
			),
		);
}
