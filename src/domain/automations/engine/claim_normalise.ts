import { parsePhoneNumberFromString } from "libphonenumber-js";
import {
	CHANNEL_ADDRESS_KIND,
	CLAIM_CHANNELS,
	type ClaimChannel,
	MAX_INBOUND_TEXT_CHARS,
	type NormalisedAddress,
} from "./claim_contract.js";
import { iso, parseInstant } from "./read.js";

/*
 * Normal forms of what a claim reads (spec E-25, contract C1 and C2). Pure and total:
 * every function takes `unknown` where the value is untrusted and never throws. Nothing
 * is guessed: a value that has no normal form is refused, never repaired.
 *
 *   phone   E.164. It must start with "+" (no country is ever assumed), hold only digits
 *           and the separators space ( ) . - after it, be a valid number and carry no
 *           extension. The library must give back exactly those digits: a number it
 *           rewrites (a doubled country code, a trunk zero) is refused.
 *   email   lower-cased whole; one "@", an ASCII local part and a domain of at least two
 *           labels. Addresses holding a character outside printable ASCII are refused
 *           before anything else, never transliterated (no Kelvin sign read as "k").
 *   both    only ASCII spaces and tabs are trimmed from either end; input longer than
 *           MAX_ADDRESS_INPUT_CHARS is not read.
 *   instant ISO 8601 with a zone (the engine's parseInstant), as Date#toISOString text.
 *   text    at most MAX_INBOUND_TEXT_CHARS UTF-16 code units; the cut alone is done here,
 *           what an over-long text means is the planner's (claim_attribution.ts,
 *           claim_facts.ts).
 */

const NOT_NORMALISABLE: NormalisedAddress = Object.freeze({
	ok: false,
	reason: "address_not_normalisable",
});
const CHANNEL_UNKNOWN: NormalisedAddress = Object.freeze({
	ok: false,
	reason: "channel_unknown",
});

/** Longer input than any address in normal form with its separators: not read at all. */
const MAX_ADDRESS_INPUT_CHARS = 320;
/** "+", then digits and the usual separators only. Linear: one character class. */
const PHONE_SHAPE = /^\+[0-9 ().-]+$/;
const PHONE_SEPARATORS = /[ ().-]/g;
/** E.164: a country code that does not start with 0, at most 15 digits in all. */
const E164 = /^\+[1-9][0-9]{6,14}$/;

const MAX_EMAIL_CHARS = 254;
const MAX_LOCAL_CHARS = 64;
const MAX_LABEL_CHARS = 63;
/** The unquoted local part of RFC 5322, lower case. Linear: one character class. */
const EMAIL_LOCAL = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/;
const EMAIL_LABEL = /^[a-z0-9-]+$/;

function channelOf(value: unknown): ClaimChannel | undefined {
	return CLAIM_CHANNELS.find((channel) => channel === value);
}

/** Printable ASCII and the tab only: anything else is refused before it is read. */
const ASCII_INPUT = /^[\t\x20-\x7e]*$/;
const EDGE_BLANKS = /^[ \t]+|[ \t]+$/g;

/** The input with ASCII spaces and tabs trimmed; undefined when it holds anything else. */
function asciiTrimmed(value: string): string | undefined {
	if (value.length > MAX_ADDRESS_INPUT_CHARS || !ASCII_INPUT.test(value))
		return undefined;
	return value.replace(EDGE_BLANKS, "");
}

function phoneE164(value: string): string | undefined {
	const trimmed = asciiTrimmed(value);
	if (trimmed === undefined) return undefined;
	if (!PHONE_SHAPE.test(trimmed)) return undefined;
	const digits = trimmed.replace(PHONE_SEPARATORS, "");
	if (!E164.test(digits)) return undefined;
	try {
		const parsed = parsePhoneNumberFromString(digits);
		if (parsed === undefined || !parsed.isValid()) return undefined;
		if (parsed.ext !== undefined && parsed.ext !== "") return undefined;
		/* The library must agree digit for digit: nothing it rewrote is sent to. */
		return parsed.number === digits ? digits : undefined;
	} catch {
		return undefined;
	}
}

function emailLabelOk(label: string): boolean {
	return (
		label.length >= 1 &&
		label.length <= MAX_LABEL_CHARS &&
		EMAIL_LABEL.test(label) &&
		!label.startsWith("-") &&
		!label.endsWith("-")
	);
}

function emailLower(value: string): string | undefined {
	const email = asciiTrimmed(value)?.toLowerCase();
	if (email === undefined) return undefined;
	if (email.length > MAX_EMAIL_CHARS) return undefined;
	const at = email.indexOf("@");
	if (at < 1 || at !== email.lastIndexOf("@")) return undefined;
	const local = email.slice(0, at);
	const domain = email.slice(at + 1);
	if (
		local.length > MAX_LOCAL_CHARS ||
		!EMAIL_LOCAL.test(local) ||
		local.startsWith(".") ||
		local.endsWith(".") ||
		local.includes("..")
	)
		return undefined;
	const labels = domain.split(".");
	if (labels.length < 2 || !labels.every(emailLabelOk)) return undefined;
	return email;
}

/**
 * The address in the normal form of its channel (C1). The channel is matched exactly
 * against CLAIM_CHANNELS: an unknown one is refused and never read as sms.
 */
export function normaliseAddress(
	channel: unknown,
	address: unknown,
): NormalisedAddress {
	const known = channelOf(channel);
	if (known === undefined) return CHANNEL_UNKNOWN;
	if (typeof address !== "string") return NOT_NORMALISABLE;
	const kind = CHANNEL_ADDRESS_KIND[known];
	let normal: string | undefined;
	switch (kind) {
		case "phone_e164":
			normal = phoneE164(address);
			break;
		case "email":
			normal = emailLower(address);
			break;
		default: {
			const unreachable: never = kind;
			return unreachable;
		}
	}
	return normal === undefined
		? NOT_NORMALISABLE
		: { ok: true, address: normal, channel: known, kind };
}

/** An address met in a list: its normal form, or the text as given when it has none. */
export interface ListAddress {
	readonly address: string;
	/** Whether the address has a normal form (C2's rule, whatever any channel says). */
	readonly normal: boolean;
}

/**
 * An address met in a list, where no channel says what it is (C2): read as an email when
 * it holds "@", else as a phone, and only by that rule (the other is never tried). One
 * that does not normalise is returned as it is, for the engine to judge, and says so.
 */
export function listAddressForm(address: string): ListAddress {
	const normal = address.includes("@")
		? emailLower(address)
		: phoneE164(address);
	return normal === undefined
		? { address, normal: false }
		: { address: normal, normal: true };
}

/** listAddressForm's address alone. */
export function normaliseListAddress(address: string): string {
	return listAddressForm(address).address;
}

/** An ISO 8601 instant with a zone, as Date#toISOString text; undefined for anything else. */
export function normaliseInstant(value: unknown): string | undefined {
	const ms = parseInstant(value);
	if (ms === undefined) return undefined;
	const text = iso(ms);
	/* An offset can carry an instant out of the years the engine reads back. */
	return parseInstant(text) === ms ? text : undefined;
}

/** The first MAX_INBOUND_TEXT_CHARS code units of the text; shorter text as it is. */
export function boundInboundText(text: string): string {
	return text.length > MAX_INBOUND_TEXT_CHARS
		? text.slice(0, MAX_INBOUND_TEXT_CHARS)
		: text;
}
