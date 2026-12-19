import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import {
	CHECKOUT_MAX_MS,
	type PaymentPort,
} from "../../adapters/payments/port.js";
import {
	invoicePayLinks,
	invoices,
	outboundMessages,
} from "../../db/schema.js";
import type { PayLinkStatus } from "../../db/schema_payments.js";
import { hostOf } from "../../domain/delivery/draft_check.js";
import { payLinkMessage } from "../../domain/office/wording.js";
import {
	type PayLinkRefusal,
	payLinkAmount,
} from "../../domain/pricing/index.js";
import { inTransaction, isUuid, type ServiceDeps } from "../deps.js";
import {
	auditOwner,
	done,
	type OwnerResult,
	refuse,
} from "../follow_ups/owner_common.js";
import { lockInvoice } from "../office/invoices.js";
import { messageToContact } from "../office/messages.js";
import { undoable } from "../office/undo.js";
import { closeCancelledPages } from "./close_pages.js";
import { cancelOpenPayLinks } from "./link_rows.js";

/*
 * Lane payments (D-181). OWNER ONLY. A pay link for an invoice: a hosted checkout page at the
 * payment provider for exactly what is still owed (decided in src/domain/pricing), and a message
 * carrying its address that waits in the outbox for the owner's yes like every other message.
 * Nothing is sent from here, no money is taken or moved from here, and no card detail is ever
 * seen: the customer types the card on the provider's page.
 *
 * Fail closed: with no provider switched on (the port is undefined), or when the provider does
 * not answer with the page that was asked for, nothing is written and nothing waits.
 */

/** A page lives a little less than the provider's own limit, so the request is never refused for it. */
export const PAY_LINK_LIFE_MS = CHECKOUT_MAX_MS - 3_600_000;

const WHY: Readonly<Record<PayLinkRefusal, string>> = {
	not_owed: "Only an issued invoice that is not fully paid gets a pay link.",
	nothing_due: "Nothing is owed on this invoice.",
	unsupported_currency:
		"A pay link is made only for a currency the office keeps in hundredths.",
	not_money: "The invoice's amounts cannot be read.",
};

export type PayLinkState =
	/** No link, or the last one was replaced or its message was dropped. */
	| "none"
	/** Its message waits in Approve. */
	| "waiting"
	/** The owner said yes; the message has not been delivered (or delivery is off). */
	| "approved"
	/** The message went out. */
	| "sent"
	/** The page lapsed unpaid. */
	| "expired"
	/** Paid on the page and recorded on the invoice. */
	| "paid_online"
	/** Paid on the page and NOT recorded on the invoice: the owner must look. */
	| "paid_unapplied";

export interface PayLinkView {
	readonly state: PayLinkState;
	readonly link_id: string | null;
	readonly amount_minor: number | null;
	readonly currency: string | null;
	readonly created_at: Date | null;
	readonly expires_at: Date | null;
	readonly settled_at: Date | null;
	readonly seen: boolean;
}

const NO_LINK: PayLinkView = {
	state: "none",
	link_id: null,
	amount_minor: null,
	currency: null,
	created_at: null,
	expires_at: null,
	settled_at: null,
	seen: true,
};

function stateOf(
	status: PayLinkStatus,
	message: string | null,
	expired: boolean,
): PayLinkState {
	if (status === "paid") return "paid_online";
	if (status === "unapplied") return "paid_unapplied";
	if (status === "cancelled") return "none";
	if (status === "expired" || expired) return "expired";
	if (message === "pending_approval") return "waiting";
	if (message === "approved") return "approved";
	if (message === "sent") return "sent";
	return "none";
}

/** The invoice's pay link as the owner is shown it: the newest one, or the newest paid one. */
export async function payLinkOf(
	deps: ServiceDeps,
	invoice_id: string,
): Promise<PayLinkView> {
	if (!isUuid(invoice_id)) return NO_LINK;
	const rows = await deps.db
		.select({ link: invoicePayLinks, message: outboundMessages.status })
		.from(invoicePayLinks)
		.leftJoin(
			outboundMessages,
			eq(outboundMessages.id, invoicePayLinks.messageId),
		)
		.where(eq(invoicePayLinks.invoiceId, invoice_id))
		.orderBy(desc(invoicePayLinks.createdAt), desc(invoicePayLinks.id))
		.limit(50);
	const now = deps.clock.now();
	const views = rows.map(({ link, message }) => ({
		state: stateOf(link.status, message, link.expiresAt <= now),
		link_id: link.id,
		amount_minor: link.amountMinor,
		currency: link.currency,
		created_at: link.createdAt,
		expires_at: link.expiresAt,
		settled_at: link.settledAt,
		seen: link.seenAt !== null,
	}));
	// Money that came in and is not on the invoice is never hidden behind a newer link.
	return (
		views.find((v) => v.state === "paid_unapplied" && !v.seen) ??
		views.find((v) => v.state !== "none") ??
		NO_LINK
	);
}

export interface PayLinkMade {
	readonly invoice_id: string;
	readonly link_id: string;
	readonly message_id: string;
	readonly amount_minor: number;
	readonly currency: string;
	readonly expires_at: Date;
}

/**
 * Makes the page at the provider and queues the message for the owner's yes. `seen` is what the
 * owner was shown (number, total and what was owed): an invoice that says something else by now is
 * refused and nothing is made.
 */
export async function createPayLink(
	deps: ServiceDeps,
	port: PaymentPort | undefined,
	input: {
		invoice_id: string;
		number: number;
		total_minor: number;
		/** What was still owed when the owner asked: the link is for exactly this. */
		balance_minor: number;
		channel: "sms" | "email";
	},
): Promise<OwnerResult<PayLinkMade>> {
	const NONE = () => refuse("not_found", "There is no such invoice.");
	if (port === undefined)
		return refuse(
			"not_allowed",
			"Online payment is not switched on: there is no payment provider configured.",
		);
	if (!isUuid(input.invoice_id)) return NONE();
	type Row = typeof invoices.$inferSelect;
	// Decided on the first read and again under the invoice's lock (FL-415): a dispute set while the
	// provider makes the page is seen there, nothing is kept, and the page is closed.
	const decide = (row: Row) => {
		if (row.number !== input.number || row.totalMinor !== input.total_minor)
			return refuse("not_allowed", "That is not this invoice's total.");
		if (row.disputedAt !== null)
			return refuse(
				"not_allowed",
				"The invoice is disputed: settle the dispute before asking for payment.",
			);
		const amount = payLinkAmount({
			state: row.state,
			currency: row.currency,
			total_minor: row.totalMinor,
			paid_minor: row.paidMinor,
		});
		if (!amount.ok)
			return refuse(
				amount.reason === "not_owed" || amount.reason === "nothing_due"
					? "invalid_transition"
					: "not_allowed",
				WHY[amount.reason],
			);
		if (amount.amount.minor !== input.balance_minor)
			return refuse(
				"not_allowed",
				"What is owed has changed since you saw it.",
			);
		return done(amount.amount);
	};
	// Read first, without a lock: the provider is never called for an invoice that would be refused.
	const [first] = await deps.db
		.select()
		.from(invoices)
		.where(eq(invoices.id, input.invoice_id));
	if (first === undefined) return NONE();
	const before = decide(first);
	if (!before.ok) return before;
	const link_id = deps.ids.uuid();
	const expires_at = new Date(deps.clock.now().getTime() + PAY_LINK_LIFE_MS);
	const business = deps.config.business.name;
	const page = await port.createCheckout({
		reference: link_id,
		amount_minor: before.value.minor,
		currency: before.value.currency,
		description: `Invoice ${first.number}${business === undefined ? "" : `, ${business}`}`,
		expires_at,
	});
	if (!page.ok)
		return refuse(
			"not_allowed",
			page.code === "not_configured"
				? "The payment provider is not set up, or refused its key. No link was made."
				: "The payment provider could not make the page just now. No link was made; try again.",
		);
	const { session_id, url } = page.value;
	const close = (ids: readonly string[]) =>
		Promise.all(
			ids.map((id) => port.expireCheckout(id).catch(() => undefined)),
		);
	const host = hostOf(url);
	if (
		!/^https:\/\/[\x21-\x7e]{1,2000}$/.test(url) ||
		host === undefined ||
		!port.link_hosts.includes(host)
	) {
		await close([session_id]);
		return refuse(
			"not_allowed",
			"The payment provider's answer could not be trusted. No link was made.",
		);
	}
	const made = await undoable<PayLinkMade>(deps, async (tx, txDeps, must) => {
		const row = await lockInvoice(tx, input.invoice_id);
		if (row === undefined) return NONE();
		const amount = must(decide(row));
		// The page was made for what was owed a moment ago: it must still be that.
		if (
			amount.minor !== before.value.minor ||
			amount.currency !== before.value.currency
		)
			return refuse(
				"not_allowed",
				"What is owed has changed since you saw it.",
			);
		await cancelOpenPayLinks(tx, txDeps, row.id);
		const zone = deps.config.locale.timezone;
		const message_id = must(
			await messageToContact(tx, txDeps, {
				contact_id: row.contactId,
				channel: input.channel,
				template: "invoice_pay_link",
				key: `office:pay_link:${link_id}`,
				body: payLinkMessage({
					business,
					number: row.number,
					amount_minor: amount.minor,
					currency: amount.currency,
					url,
					until:
						zone === undefined
							? null
							: new Intl.DateTimeFormat("en-CA", {
									timeZone: zone,
									month: "long",
									day: "numeric",
									hour: "numeric",
									minute: "2-digit",
									timeZoneName: "short",
								}).format(page.value.expires_at),
				}),
			}),
		);
		if (message_id === null)
			return refuse("invalid_input", "A pay link goes by text or email.");
		await tx.insert(invoicePayLinks).values({
			id: link_id,
			invoiceId: row.id,
			provider: port.provider,
			sessionId: session_id,
			url,
			amountMinor: amount.minor,
			currency: amount.currency,
			status: "open",
			messageId: message_id,
			expiresAt: page.value.expires_at,
			createdAt: deps.clock.now(),
		});
		await auditOwner(tx, deps, "pay_link_queued", "invoice", row.id, {
			link_id,
			message_id,
			amount_minor: amount.minor,
			channel: input.channel,
			provider: port.provider,
		});
		return done({
			invoice_id: row.id,
			link_id,
			message_id,
			amount_minor: amount.minor,
			currency: amount.currency,
			expires_at: page.value.expires_at,
		});
	});
	// Nothing was kept: the page made a moment ago must not take a payment. Kept: the old ones must
	// not (FL-411: every cancelled page still live is closed, the replaced ones among them).
	if (made.ok) await closeCancelledPages(deps, port).catch(() => undefined);
	else await close([session_id]);
	return made;
}

export interface OnlinePaymentNews {
	readonly link_id: string;
	readonly invoice_id: string;
	readonly number: number;
	readonly applied: boolean;
	readonly settled_at: Date | null;
}

/** Payments that came in on a pay link and that the owner has not looked at, oldest first. */
export async function unseenOnlinePayments(
	deps: ServiceDeps,
): Promise<OnlinePaymentNews[]> {
	const rows = await deps.db
		.select({
			link_id: invoicePayLinks.id,
			invoice_id: invoicePayLinks.invoiceId,
			number: invoices.number,
			status: invoicePayLinks.status,
			settled_at: invoicePayLinks.settledAt,
		})
		.from(invoicePayLinks)
		.innerJoin(invoices, eq(invoices.id, invoicePayLinks.invoiceId))
		.where(
			and(
				inArray(invoicePayLinks.status, ["paid", "unapplied"]),
				isNull(invoicePayLinks.seenAt),
			),
		)
		.orderBy(invoicePayLinks.settledAt, invoicePayLinks.id)
		.limit(200);
	return rows.map((r) => ({
		link_id: r.link_id,
		invoice_id: r.invoice_id,
		number: r.number,
		applied: r.status === "paid",
		settled_at: r.settled_at,
	}));
}

/** The owner looked at the invoice: what came in on its links is no longer news. */
export async function markOnlinePaymentsSeen(
	deps: ServiceDeps,
	invoice_id: string,
): Promise<OwnerResult<{ seen: number }>> {
	if (!isUuid(invoice_id))
		return refuse("not_found", "There is no such invoice.");
	return inTransaction(deps, async (tx) => {
		const changed = await tx
			.update(invoicePayLinks)
			.set({ seenAt: deps.clock.now() })
			.where(
				and(
					eq(invoicePayLinks.invoiceId, invoice_id),
					inArray(invoicePayLinks.status, ["paid", "unapplied"]),
					isNull(invoicePayLinks.seenAt),
				),
			)
			.returning({ id: invoicePayLinks.id });
		return done({ seen: changed.length });
	});
}
