import { and, asc, eq, isNull } from "drizzle-orm";
import {
	invoicePayLinks,
	paymentEventOutcomes,
	paymentProviderEvents,
} from "../../db/schema.js";
import type { PaymentEventOutcome } from "../../db/schema_payments.js";
import { ONLINE_PAYMENT_METHOD } from "../../domain/office/vocabulary.js";
import { judgeOnlinePayment } from "../../domain/pricing/index.js";
import { recordAudit } from "../audit.js";
import { inTransaction, type ServiceDeps } from "../deps.js";
import { lockInvoice, putPayment } from "../office/invoices.js";
import { cancelOpenPayLinks } from "./link_rows.js";

/*
 * Lane payments (D-182). OWNER'S SIDE. What a payment provider's signed event becomes. The public
 * line may only write an event down (events.ts); this applies it, once, with the invoice locked:
 *
 * - `checkout_paid` for a link of ours, with exactly the link's amount and currency, on an invoice
 *   that is still owed and not for more than is owed (src/domain/pricing judges): one payment row,
 *   recorded exactly as the owner's own record of a payment is (putPayment), method `card_online`.
 * - a paid event that fails any of that, or is for an invoice the owner marked disputed (FL-415),
 *   is kept `unapplied` with the reason: the invoice is not
 *   touched, the owner is told, and what happens to the money is his to decide at the provider.
 * - `checkout_expired`: the link is marked lapsed if it was still open.
 * - an event for a page that is not a link of ours is `unmatched`.
 *
 * Settling runs before the owner's invoices and alerts are read, and on each beat of the phone's
 * push notifier, so a payment shows up without anyone asking.
 */

type Event = typeof paymentProviderEvents.$inferSelect;

async function settleOne(
	deps: ServiceDeps,
	event: Event,
): Promise<PaymentEventOutcome | undefined> {
	return inTransaction(deps, async (tx, txDeps) => {
		const [found] = await tx
			.select()
			.from(invoicePayLinks)
			.where(
				and(
					eq(invoicePayLinks.provider, event.provider),
					eq(invoicePayLinks.sessionId, event.sessionId),
				),
			);
		// The invoice first, as every other act on it does; then the link again, under that lock.
		const invoice =
			found === undefined ? undefined : await lockInvoice(tx, found.invoiceId);
		const [link] =
			found === undefined
				? []
				: await tx
						.select()
						.from(invoicePayLinks)
						.where(eq(invoicePayLinks.id, found.id))
						.for("update");
		// Two settlers lock the same invoice: the second finds the outcome and stops.
		const [already] = await tx
			.select({ outcome: paymentEventOutcomes.outcome })
			.from(paymentEventOutcomes)
			.where(eq(paymentEventOutcomes.eventId, event.id))
			.for("update");
		if (already !== undefined) return already.outcome;
		const at = deps.clock.now();
		const keep = async (
			outcome: PaymentEventOutcome,
			reason: string | null,
		) => {
			await tx
				.insert(paymentEventOutcomes)
				.values({
					eventId: event.id,
					outcome,
					reason,
					linkId: link?.id ?? null,
					settledAt: at,
				})
				.onConflictDoNothing();
			return outcome;
		};
		if (
			link === undefined ||
			invoice === undefined ||
			// The provider hands the link's id back: an event that names another is not this link's.
			(event.reference !== null && event.reference !== link.id)
		)
			return keep("unmatched", null);
		if (event.kind === "checkout_expired") {
			if (link.status === "open")
				await tx
					.update(invoicePayLinks)
					.set({ status: "expired", settledAt: at })
					.where(eq(invoicePayLinks.id, link.id));
			return keep("lapsed", null);
		}
		const unapplied = async (reason: string) => {
			// A link that already took its payment keeps it: a second event changes nothing on it.
			if (link.status !== "paid")
				await tx
					.update(invoicePayLinks)
					.set({ status: "unapplied", settledAt: at, seenAt: null })
					.where(eq(invoicePayLinks.id, link.id));
			await recordAudit(tx, {
				actor_type: "system",
				action: "online_payment_unapplied",
				entity_type: "invoice",
				entity_id: invoice.id,
				data: { link_id: link.id, reason, provider: event.provider },
				at,
			});
			return keep("unapplied", reason);
		};
		if (link.status === "paid") return unapplied("link_already_paid");
		const judged =
			event.amountMinor === null || event.currency === null
				? ({ apply: false, reason: "amount_differs" } as const)
				: judgeOnlinePayment({
						link: { minor: link.amountMinor, currency: link.currency },
						reported: { minor: event.amountMinor, currency: event.currency },
						invoice: {
							state: invoice.state,
							currency: invoice.currency,
							total_minor: invoice.totalMinor,
							paid_minor: invoice.paidMinor,
						},
						// FL-415: read under the invoice's lock, like everything else here.
						disputed: invoice.disputedAt !== null,
					});
		if (!judged.apply) return unapplied(judged.reason);
		const put = await putPayment(tx, txDeps, invoice, {
			amount_minor: judged.amount.minor,
			method: ONLINE_PAYMENT_METHOD,
			received_at: event.receivedAt,
			recorded_by: "payment_provider",
		});
		// Any link still open for this invoice (this one too) asks for money that is now paid: it is
		// closed, and a message that has not left can no longer be released.
		await cancelOpenPayLinks(tx, txDeps, invoice.id);
		await tx
			.update(invoicePayLinks)
			.set({
				status: "paid",
				settledAt: at,
				paymentId: put.payment_id,
				seenAt: null,
			})
			.where(eq(invoicePayLinks.id, link.id));
		return keep("applied", null);
	});
}

/** Where an event that could not be settled is told: its id and the error's class, nothing else. */
export interface SettleLogger {
	warn(fields: Record<string, unknown>, message: string): void;
}

/**
 * Settles every event not settled yet, oldest first. One event that throws is told to the logger
 * and left unsettled for the next round (FL-412): the events after it are still settled.
 */
export async function settlePaymentEvents(
	deps: ServiceDeps,
	logger?: SettleLogger,
): Promise<Record<PaymentEventOutcome, number>> {
	const waiting = await deps.db
		.select({ event: paymentProviderEvents })
		.from(paymentProviderEvents)
		.leftJoin(
			paymentEventOutcomes,
			eq(paymentEventOutcomes.eventId, paymentProviderEvents.id),
		)
		.where(isNull(paymentEventOutcomes.eventId))
		.orderBy(
			asc(paymentProviderEvents.receivedAt),
			asc(paymentProviderEvents.id),
		)
		.limit(200);
	const counts = { applied: 0, unapplied: 0, lapsed: 0, unmatched: 0 };
	for (const { event } of waiting) {
		try {
			const outcome = await settleOne(deps, event);
			if (outcome !== undefined) counts[outcome]++;
		} catch (error) {
			logger?.warn(
				{
					event_id: event.id,
					provider_event_id: event.eventId,
					error_class:
						error instanceof Error ? error.constructor.name : typeof error,
				},
				"payment event not settled; it is tried again on the next round",
			);
		}
	}
	return counts;
}
