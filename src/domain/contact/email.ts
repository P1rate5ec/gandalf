import { z } from "zod";
import { err, ok, type Result } from "../shared/result.js";
import type { ContactError } from "./types.js";

const emailSchema = z.email();
const MAX_EMAIL_LENGTH = 254;

const SPOKEN_TOKENS: Readonly<Record<string, string>> = {
	at: "@",
	dot: ".",
	underscore: "_",
	dash: "-",
	hyphen: "-",
	plus: "+",
};

/** The symbol a spoken word stands for: own keys of SPOKEN_TOKENS only (H1C-4: never "constructor"). */
function symbolOfWord(token: string): string | undefined {
	const word = token.toLowerCase();
	return Object.hasOwn(SPOKEN_TOKENS, word) ? SPOKEN_TOKENS[word] : undefined;
}

function invalidEmail(): Result<never, ContactError> {
	return err({
		code: "invalid_email",
		message: "That is not a valid email address.",
	});
}

/** Trims, resolves spoken forms ("at", "dot"), lowercases the domain, validates shape. */
export function normalizeEmail(input: string): Result<string, ContactError> {
	const trimmed = input.trim();
	const tokens = trimmed.split(/\s+/);
	const isSpoken = tokens.length > 1;
	const hasSpokenWord = tokens.some(
		(token) => symbolOfWord(token) !== undefined,
	);
	// A literal "@" with stray spaces is a typo, not speech: do not glue the pieces together.
	if (isSpoken && trimmed.includes("@") && !hasSpokenWord)
		return invalidEmail();
	const joined = isSpoken
		? tokens.map((token) => symbolOfWord(token) ?? token).join("")
		: trimmed;
	const at = joined.lastIndexOf("@");
	if (at < 1 || joined.length > MAX_EMAIL_LENGTH) return invalidEmail();
	const candidate = `${joined.slice(0, at)}@${joined.slice(at + 1).toLowerCase()}`;
	const parsed = emailSchema.safeParse(candidate);
	return parsed.success ? ok(parsed.data) : invalidEmail();
}

const SYMBOL_WORDS: Readonly<Record<string, string>> = {
	".": "dot",
	_: "underscore",
	"-": "dash",
	"+": "plus",
};

function spell(text: string): string {
	return text
		.toLowerCase()
		.split("")
		.map(
			(char) => SYMBOL_WORDS[char] ?? (/[a-z0-9]/.test(char) ? char : "symbol"),
		)
		.join(" ");
}

/**
 * K-02: an all-letter domain label holding one of these is spelled, never said as a
 * word, so a read-back can never say "nocharge" or "freegift" aloud. The spoken-claims
 * guard's word patterns do not catch such run-together words.
 */
export const SPELLED_DOMAIN_SUBSTRINGS: readonly string[] = [
	"free",
	"charge",
	"cost",
	"discount",
	"waiv",
	"complimentary",
	"gratis",
	"rebate",
	"bogo",
	"gift",
];

function sayAsWord(label: string): boolean {
	return (
		/^[a-z]+$/.test(label) &&
		!SPELLED_DOMAIN_SUBSTRINGS.some((part) => label.includes(part))
	);
}

/**
 * Spells the local part; says all-letter domain labels as words, spells the rest
 * (and every label holding one of SPELLED_DOMAIN_SUBSTRINGS).
 */
export function formatEmailForSpeech(email: string): string {
	const at = email.lastIndexOf("@");
	const local = at < 0 ? email : email.slice(0, at);
	const domain = at < 0 ? "" : email.slice(at + 1);
	const labels = domain
		.toLowerCase()
		.split(".")
		.filter((label) => label.length > 0)
		.map((label) => (sayAsWord(label) ? label : spell(label)));
	return [spell(local), "at", labels.join(" dot ")]
		.filter((part) => part.length > 0)
		.join(" ");
}
