import { and, eq } from "drizzle-orm";
import { invoicePayLinks } from "../../db/schema.js";
import type { ServiceDeps, Tx } from "../deps.js";
import { withdrawMessage } from "../office/messages.js";

/*
 * Lane payments (D-181). The rows of pay links as the invoice's own acts need them, with no
 * import of the invoice service (which imports this).
 */

/**
 * The invoice's open pay link no longer asks for the right amount (a payment was recorded, the
 * invoice was void, a newer link replaces it): it is closed here and its message, if it has not
 * left, can no longer be released. The provider's page itself is closed by the caller where it
 * holds the provider's port, or lapses by itself; a payment made on it meanwhile is kept
 * unapplied for the owner (settle.ts). Returns the provider pages to close.
 */
export async function cancelOpenPayLinks(
	tx: Tx,
	deps: ServiceDeps,
	invoice_id: string,
): Promise<{ provider: string; session_id: string }[]> {
	const closed = await tx
		.update(invoicePayLinks)
		.set({ status: "cancelled", settledAt: deps.clock.now() })
		.where(
			and(
				eq(invoicePayLinks.invoiceId, invoice_id),
				eq(invoicePayLinks.status, "open"),
			),
		)
		.returning({
			provider: invoicePayLinks.provider,
			session_id: invoicePayLinks.sessionId,
			message_id: invoicePayLinks.messageId,
		});
	for (const link of closed) await withdrawMessage(tx, link.message_id);
	return closed.map(({ provider, session_id }) => ({ provider, session_id }));
}
