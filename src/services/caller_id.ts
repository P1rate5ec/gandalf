import { parsePhoneNumberFromString } from "libphonenumber-js";

/*
 * H-1: the one normalisation of a transport's caller ID. Carriers send placeholders
 * for withheld numbers ("anonymous", "restricted", "unknown", "private", empty, SIP
 * URIs, national numbers without "+"); Twilio also sends "+266696687". None of them is
 * an identity: they all become null. Only a string that is E.164 in form ("+" then 8 to
 * 15 digits, no leading zero) AND that libphonenumber-js parses as a valid number is
 * kept, unchanged.
 */

const E164_FORM = /^\+[1-9]\d{7,14}$/;

/** Known withheld-number sentinels that look like E.164. */
const ANONYMOUS_SENTINELS: ReadonlySet<string> = new Set(["+266696687"]);

export interface CallerIdNormalization {
	e164: string | null;
	/** Length of the raw value (never the value itself), for the audit trail. */
	raw_length: number;
	/** True when a non-empty raw value was discarded. */
	discarded: boolean;
}

export function normalizeCallerId(
	raw: string | null | undefined,
): CallerIdNormalization {
	const value = typeof raw === "string" ? raw : "";
	const raw_length = value.length;
	const kept =
		E164_FORM.test(value) &&
		!ANONYMOUS_SENTINELS.has(value) &&
		parsePhoneNumberFromString(value)?.isValid() === true;
	return {
		e164: kept ? value : null,
		raw_length,
		discarded: !kept && raw_length > 0,
	};
}

/** The E.164 caller ID or null. */
export function callerIdOrNull(raw: string | null | undefined): string | null {
	return normalizeCallerId(raw).e164;
}
