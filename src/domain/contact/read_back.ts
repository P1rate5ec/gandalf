import { formatEmailForSpeech } from "./email.js";
import { formatAddressForSpeech } from "./name_address.js";
import { formatPhoneForSpeech } from "./phone.js";
import type { PreferredContactMethod } from "./types.js";

export interface CallerDetails {
	name?: string | undefined;
	phone?: string | undefined;
	email?: string | undefined;
	address?: string | undefined;
	preferred_method?: PreferredContactMethod | undefined;
}

const METHOD_PHRASES: Readonly<Record<PreferredContactMethod, string>> = {
	phone: "phone call",
	sms: "text message",
	email: "email",
};

/** Fixed order: name, phone, email, address, preferred method. Provided fields only. */
export function buildCallerDetailsReadBack(details: CallerDetails): string {
	const sentences: string[] = [];
	if (details.name) sentences.push(`I have your name as ${details.name}.`);
	if (details.phone) {
		sentences.push(
			`Your phone number is ${formatPhoneForSpeech(details.phone)}.`,
		);
	}
	if (details.email)
		sentences.push(`Your email is ${formatEmailForSpeech(details.email)}.`);
	if (details.address) {
		sentences.push(
			`Your address is ${formatAddressForSpeech(details.address)}.`,
		);
	}
	if (details.preferred_method) {
		sentences.push(
			`You prefer to be contacted by ${METHOD_PHRASES[details.preferred_method]}.`,
		);
	}
	return sentences.join(" ");
}
