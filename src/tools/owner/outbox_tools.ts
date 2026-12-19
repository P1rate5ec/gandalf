import { z } from "zod";
import { flagsSeen } from "../../domain/delivery/draft_check.js";
import { maskContactData } from "../../domain/safety/mask_contact_data.js";
import { sendChangeOrder } from "../../services/office/change_orders.js";
import { sendEstimate } from "../../services/office/estimates.js";
import { issueInvoice } from "../../services/office/invoices.js";
import { CHANNELS } from "../../services/office/messages.js";
import { sendPurchaseRequest } from "../../services/office/purchases.js";
import { DOCUMENT_KINDS } from "../../services/office/release.js";
import {
	approveOutboundMessage,
	dropOutboundMessage,
	getWaitingMessage,
	listWaitingMessages,
} from "../../services/owner/outbound_approval.js";
import {
	changeOrderRecord,
	estimateRecord,
	invoiceRecord,
	purchaseRequestRecord,
	totalOf,
} from "./office_records.js";
import { found, NOT_FOUND, outside, settle, uuid } from "./results.js";
import {
	type AnyOwnerTool,
	defineOwnerTool,
	type OwnerToolContext,
	type Recorded,
} from "./types.js";

/**
 * Messages in the outbox that wait for the owner: an estimate, an invoice, a purchase request,
 * a reply to a buyer, a message drafted for a contact. The one release there is
 * (outbound_approval.ts): the owner says yes to the recipient, the address, the channel and the
 * whole text, with their hash, and nothing else can be released by that yes. Nothing is sent
 * here; delivery is off until it is configured.
 */

const list = defineOwnerTool({
	name: "outgoing_list",
	scope: "owner",
	description:
		"Messages in the outbox that wait for the owner's release, oldest first: documents, replies to buyers, drafts.",
	args: z.strictObject({}),
	effects: () => ["read"],
	summary: () => "list the messages that wait for release",
	async execute(ctx) {
		const rows = (await listWaitingMessages(ctx.deps)).slice(0, 50);
		return found(
			{
				messages: rows.map((m) => ({
					message_id: m.id,
					channel: m.channel,
					to_address: maskContactData(m.to).text,
					template: m.template,
					contact_id: m.contact_id,
					created_at: m.created_at.toISOString(),
				})),
			},
			rows.map((m) =>
				outside("outbound_messages.record", m.id, {
					to: m.recipient_name,
					text: m.body,
				}),
			),
		);
	},
});

/** The whole message, unmasked, as it would leave: for the owner, never for a model. */
async function message(
	ctx: OwnerToolContext,
	{ message_id }: { message_id: string },
): Promise<Recorded> {
	const row = await getWaitingMessage(ctx.deps, message_id);
	if (row === undefined) return { ok: false, result: NOT_FOUND };
	return {
		ok: true,
		record: {
			recipient_name: row.recipient_name ?? "not on the contact list",
			contact_id: row.contact_id ?? "",
			channel: row.channel,
			to_address: row.to,
			body: row.body,
			content_sha256: row.content_sha256,
			template: row.template,
			// D-179: what the written-draft check found is read out with it, and the yes covers it.
			checks:
				row.flags.length === 0
					? "nothing found"
					: row.flags.map((flag) => flag.why).join(" "),
			flags_seen: flagsSeen(row.flags),
		},
	};
}
const seenOf = (record: Readonly<Record<string, unknown>> | undefined) => ({
	/* Nothing read is nothing approved: no message has this hash. */
	content_sha256: String(record?.content_sha256 ?? "none"),
	/* Nothing read: the check's findings were not read out, so a flagged message is refused. */
	...(typeof record?.flags_seen === "string"
		? { flags_seen: record.flags_seen }
		: {}),
	by: "owner",
});

const release = defineOwnerTool({
	name: "outgoing_release",
	scope: "owner",
	description:
		"Release one waiting message. The owner is read its recipient, address, channel and whole text and asked to approve exactly that; a changed message is refused. The estimate, invoice, change order or purchase request it carries counts as sent from then.",
	args: z.strictObject({ message_id: uuid }),
	effects: () => ["send", "crm_record"],
	summary: () => "release a message, in exactly these words, to this address",
	record: message,
	execute: (ctx, a, record) =>
		settle(approveOutboundMessage(ctx.deps, { ...a, ...seenOf(record) })),
});

const drop = defineOwnerTool({
	name: "outgoing_drop",
	scope: "owner",
	description:
		"Drop one waiting message, so that it can never be sent; a document it carries is taken back. The owner is asked to approve it.",
	args: z.strictObject({ message_id: uuid }),
	effects: () => ["crm_record"],
	summary: () => "drop a waiting message",
	record: message,
	execute: (ctx, a, record) =>
		settle(dropOutboundMessage(ctx.deps, { ...a, ...seenOf(record) })),
});

const DOCUMENTS = {
	estimate: (id: string) => ({ estimate_id: id }),
	change_order: (id: string) => ({ change_order_id: id }),
	invoice: (id: string) => ({ invoice_id: id }),
	purchase_request: (id: string) => ({ purchase_request_id: id }),
} as const;

const sentMyself = defineOwnerTool({
	name: "document_sent_myself",
	scope: "owner",
	description:
		"Record that the owner sent a document or handed it over themselves: an approved estimate or change order, a draft invoice (with its due day), a drafted purchase request. A message of it that still waits is dropped. The owner is asked to approve it.",
	args: z.strictObject({
		document: z.enum(DOCUMENT_KINDS),
		document_id: uuid,
		number: z.number().int().positive(),
		version: z.number().int().min(0).describe("an estimate's version, else 0"),
		total_minor: z.number().int().min(0).describe("0 for a purchase request"),
		due_on: z
			.string()
			.max(10)
			.describe('an invoice\'s due day, such as 2030-01-31, else ""'),
		channel: z.enum(CHANNELS).describe("how the owner sent it"),
	}),
	effects: () => ["crm_record"],
	summary: (a, r) =>
		`record that you sent ${a.document.replace("_", " ")} ${a.number}${totalOf(r)}${a.due_on === "" ? "" : `, due ${a.due_on}`}, yourself, by ${a.channel.replace("_", " ")}`,
	async record(ctx, a) {
		const id = DOCUMENTS[a.document](a.document_id);
		return "estimate_id" in id
			? estimateRecord(ctx, id)
			: "change_order_id" in id
				? changeOrderRecord(ctx, id)
				: "invoice_id" in id
					? invoiceRecord(ctx, id)
					: purchaseRequestRecord(ctx, id);
	},
	execute(ctx, a) {
		const { number, total_minor, channel } = a;
		const seen = { number, total_minor, channel, by_owner: true };
		const id = DOCUMENTS[a.document](a.document_id);
		return settle(
			"estimate_id" in id
				? sendEstimate(ctx.deps, { ...seen, ...id, version: a.version })
				: "change_order_id" in id
					? sendChangeOrder(ctx.deps, { ...seen, ...id })
					: "invoice_id" in id
						? issueInvoice(ctx.deps, { ...seen, ...id, due_on: a.due_on })
						: sendPurchaseRequest(ctx.deps, {
								...id,
								number,
								channel,
								by_owner: true,
							}),
		);
	},
});

export const OUTBOX_TOOLS: readonly AnyOwnerTool[] = [
	list,
	release,
	drop,
	sentMyself,
];
