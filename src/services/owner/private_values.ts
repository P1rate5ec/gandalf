import { contacts } from "../../db/schema.js";
import type { ServiceDeps } from "../deps.js";

/*
 * OWNER ONLY, read-only (D-134 item 2): the phone numbers and emails stored for contacts, so
 * that typed text holding one is asked even when the agent never read it (the contact search
 * masks them). Deleted contacts count too: their numbers are still the owner's private data.
 */

/** More rows than this and the answer is not whole: the caller asks every typed text. */
export const MAX_CONTACT_ROWS = 100_000;

export async function storedContactValues(deps: ServiceDeps): Promise<{
	readonly phones: string[];
	readonly emails: string[];
	readonly whole: boolean;
}> {
	const rows = await deps.db
		.select({
			phone: contacts.phoneE164,
			raw: contacts.phoneRaw,
			email: contacts.email,
		})
		.from(contacts)
		.limit(MAX_CONTACT_ROWS + 1);
	const phones: string[] = [];
	const emails: string[] = [];
	for (const row of rows.slice(0, MAX_CONTACT_ROWS)) {
		if (typeof row.phone === "string" && row.phone !== "")
			phones.push(row.phone);
		if (typeof row.raw === "string" && row.raw !== "") phones.push(row.raw);
		if (typeof row.email === "string" && row.email !== "")
			emails.push(row.email);
	}
	return { phones, emails, whole: rows.length <= MAX_CONTACT_ROWS };
}
