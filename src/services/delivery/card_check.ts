import { eq } from "drizzle-orm";
import { contacts, purchaseRequests, suppliers } from "../../db/schema.js";
import { mayHoldCard } from "../../domain/delivery/card_address.js";
import type { ServiceDeps } from "../deps.js";
import type { Loaded } from "./settings.js";

/*
 * The one look for a card number before anything goes to a customer: the delivery worker's
 * messages and follow-ups, and the receptionist's text replies.
 */

/**
 * Ruling (e): a message to a customer is looked at once more before it goes, whatever its row
 * says: an address that may be a card number, or a card number in the words or the person's
 * name, blocks it for good. Fail closed: an approval stored before the check could hold sends
 * nothing.
 */
export async function withoutCard(
	deps: ServiceDeps,
	loaded: Loaded | undefined,
	message_id?: string,
): Promise<Loaded | undefined> {
	if (loaded === undefined) return undefined;
	const [person] =
		loaded.contact_id === null
			? []
			: await deps.db
					.select({ name: contacts.fullName })
					.from(contacts)
					.where(eq(contacts.id, loaded.contact_id));
	return mayHoldCard({
		address: loaded.address,
		name:
			person?.name ??
			(message_id === undefined ? null : await supplierOf(deps, message_id)),
		words: loaded.body,
	})
		? {
				...loaded,
				facts: { ...loaded.facts, wanted: { block: "card_number" } },
			}
		: loaded;
}

/** The supplier a purchase request's message goes to, as the approve path reads it (nameOf). */
async function supplierOf(
	deps: ServiceDeps,
	message_id: string,
): Promise<string | null> {
	const [found] = await deps.db
		.select({ name: suppliers.name })
		.from(purchaseRequests)
		.innerJoin(suppliers, eq(suppliers.id, purchaseRequests.supplierId))
		.where(eq(purchaseRequests.messageId, message_id))
		.limit(1);
	return found?.name ?? null;
}
