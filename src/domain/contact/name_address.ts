import { CARD_REDACTION_MARK } from "../safety/redact_card_numbers.js";
import { err, ok, type Result } from "../shared/result.js";
import type { ContactError } from "./types.js";

const MAX_NAME_LENGTH = 120;
const MAX_ADDRESS_LENGTH = 300;
const MIN_SPOKEN_DIGIT_RUN = 4;
/** The redaction mark's words, without its brackets. */
const MARK_WORDS = CARD_REDACTION_MARK.slice(1, -1).toLowerCase();

function collapse(input: string): string {
	return input.trim().replace(/\s+/g, " ");
}

function titleCase(value: string): string {
	return value.replace(
		/(^|[\s\-'])(\p{L})/gu,
		(_, lead: string, letter: string) => `${lead}${letter.toUpperCase()}`,
	);
}

/** Collapses whitespace; title-cases only ALL CAPS or all lower input. */
export function normalizeName(input: string): Result<string, ContactError> {
	const name = collapse(input);
	const reject = (message: string) =>
		err({ code: "invalid_name" as const, message });
	if (name.length === 0) return reject("Name is empty.");
	if (name.length > MAX_NAME_LENGTH) return reject("Name is too long.");
	if (/\d/.test(name)) return reject("Name must not contain digits.");
	// OP-29: the card redaction mark (in any capitalisation) is never part of a name.
	if (name.toLowerCase().includes(MARK_WORDS))
		return reject("Name must not hold a redaction mark.");
	if (/[@/\\]|www\.|\.[a-z]{2,}\b/i.test(name))
		return reject("Name must not be a link or address.");
	const isUniformCase =
		name === name.toUpperCase() || name === name.toLowerCase();
	return ok(isUniformCase ? titleCase(name.toLowerCase()) : name);
}

/** Keeps the address as free text; no geocoding. */
export function normalizeAddress(input: string): Result<string, ContactError> {
	const address = collapse(input);
	if (address.length === 0) {
		return err({ code: "invalid_address", message: "Address is empty." });
	}
	if (address.length > MAX_ADDRESS_LENGTH) {
		return err({ code: "invalid_address", message: "Address is too long." });
	}
	return ok(address);
}

/** Reads runs of 4+ digits one digit at a time. */
export function formatAddressForSpeech(address: string): string {
	return address.replace(
		new RegExp(`\\d{${MIN_SPOKEN_DIGIT_RUN},}`, "g"),
		(run) => run.split("").join(" "),
	);
}
