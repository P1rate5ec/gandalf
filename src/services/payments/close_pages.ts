import { and, eq, gt } from "drizzle-orm";
import type { PaymentPort } from "../../adapters/payments/port.js";
import { invoicePayLinks } from "../../db/schema.js";
import type { ServiceDeps } from "../deps.js";

/*
 * FL-411 (review 2026-12-19). A pay link cancelled by the invoice's own acts (a payment recorded by
 * hand, a void, a newer link, a payment that came in online) still has a live page at the
 * provider until it lapses. Those acts run where no provider is held (the owner's computer, his
 * assistant's tools), so the cancelled row itself is the queue: a cancelled link whose page has
 * not lapsed (`expires_at` still ahead) is closed here, by whoever holds the port (the phone API's
 * minute beat, and its own routes right after the act). A closed page's `expires_at` is set to
 * the moment it was closed, so it is closed once. The provider failing leaves it for the next
 * round; "rejected" (already closed or paid at the provider) counts as closed. No port (online
 * payment off): nothing is done and the page lapses by itself, at most a day after it was made.
 * A payment made on a cancelled page meanwhile is kept unapplied for the owner (settle.ts).
 */

const MOST_PER_ROUND = 50;

export async function closeCancelledPages(
	deps: ServiceDeps,
	port: PaymentPort | undefined,
): Promise<{ closed: number; left: number }> {
	if (port === undefined) return { closed: 0, left: 0 };
	const now = deps.clock.now();
	const open = await deps.db
		.select({
			id: invoicePayLinks.id,
			session_id: invoicePayLinks.sessionId,
		})
		.from(invoicePayLinks)
		.where(
			and(
				eq(invoicePayLinks.provider, port.provider),
				eq(invoicePayLinks.status, "cancelled"),
				gt(invoicePayLinks.expiresAt, now),
			),
		)
		.orderBy(invoicePayLinks.createdAt, invoicePayLinks.id)
		.limit(MOST_PER_ROUND);
	let closed = 0;
	for (const link of open) {
		const done = await port
			.expireCheckout(link.session_id)
			.catch(() => ({ ok: false, code: "unavailable" }) as const);
		if (!done.ok && done.code !== "rejected") continue;
		await deps.db
			.update(invoicePayLinks)
			.set({ expiresAt: deps.clock.now() })
			.where(
				and(
					eq(invoicePayLinks.id, link.id),
					eq(invoicePayLinks.status, "cancelled"),
				),
			);
		closed++;
	}
	return { closed, left: open.length - closed };
}
