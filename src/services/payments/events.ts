import type { PaymentEvent } from "../../adapters/payments/port.js";
import { paymentProviderEvents } from "../../db/schema.js";
import { MAX_AMOUNT_MINOR_UNITS } from "../../domain/pricing/index.js";
import type { ServiceDeps } from "../deps.js";

/*
 * Lane payments (D-182). The PUBLIC side of a payment provider's event: the line that receives it
 * (`pnpm carrier`, the public role) verifies the signature and may only write the event down, once.
 * It touches no invoice, no payment and no pay link: the owner's side applies it (settle.ts), as
 * with a customer's answer on an estimate link (D-166).
 */

/** Kept once by (provider, event id): the provider's second telling of the same event is a duplicate. */
export async function recordPaymentEvent(
	deps: ServiceDeps,
	event: PaymentEvent,
): Promise<"recorded" | "duplicate"> {
	const amount = event.amount_minor;
	const kept = await deps.db
		.insert(paymentProviderEvents)
		.values({
			id: deps.ids.uuid(),
			provider: event.provider,
			eventId: event.event_id,
			kind: event.kind,
			sessionId: event.session_id,
			reference: event.reference,
			// More than a column holds is not an amount this code records: null is never applied.
			amountMinor:
				amount !== null && amount <= MAX_AMOUNT_MINOR_UNITS ? amount : null,
			currency: event.currency,
			receivedAt: deps.clock.now(),
		})
		.onConflictDoNothing({
			target: [paymentProviderEvents.provider, paymentProviderEvents.eventId],
		})
		.returning({ id: paymentProviderEvents.id });
	return kept.length === 0 ? "duplicate" : "recorded";
}
