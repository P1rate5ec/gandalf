export interface DedupeInput {
	phone_e164?: string | null | undefined;
	email?: string | null | undefined;
}

/** Stable identity key: E.164 phone, else lowercased email, else null. */
export function dedupeKey(contact: DedupeInput): string | null {
	const phone = contact.phone_e164?.trim();
	if (phone) return phone;
	const email = contact.email?.trim().toLowerCase();
	return email ? email : null;
}
