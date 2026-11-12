/** Expected failure from contact capture. `digits` is set only for `country_unknown`. */
export interface ContactError {
	code:
		| "invalid_phone"
		| "country_unknown"
		| "invalid_email"
		| "invalid_name"
		| "invalid_address"
		| "invalid_preferred_method";
	message: string;
	digits?: string;
}

export const PREFERRED_CONTACT_METHODS = ["phone", "sms", "email"] as const;
export type PreferredContactMethod = (typeof PREFERRED_CONTACT_METHODS)[number];
