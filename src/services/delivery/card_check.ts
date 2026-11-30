import { eq } from "drizzle-orm";
import { contacts } from "../../db/schema.js";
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
		name: person?.name ?? null,
		words: loaded.body,
	})
		? {
				...loaded,
				facts: { ...loaded.facts, wanted: { block: "card_number" } },
			}
		: loaded;
}
