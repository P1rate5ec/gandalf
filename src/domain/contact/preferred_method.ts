import { err, ok, type Result } from "../shared/result.js";
import type { ContactError, PreferredContactMethod } from "./types.js";

const PATTERNS: readonly [PreferredContactMethod, RegExp][] = [
	["sms", /\b(text|texts|texting|sms|message)\b/],
	["email", /\be-?mail\b|\bmail\b/],
	["phone", /\b(call|calls|phone|ring|voice)\b/],
];

/** Parses a loose spoken preference; ambiguous or unknown input is an error. */
export function parsePreferredContactMethod(
	input: string,
): Result<PreferredContactMethod, ContactError> {
	const text = input.toLowerCase();
	const matches = PATTERNS.filter(([, pattern]) => pattern.test(text));
	const first = matches[0];
	if (matches.length === 1 && first !== undefined) return ok(first[0]);
	return err({
		code: "invalid_preferred_method",
		message:
			matches.length > 1
				? "Preference is ambiguous."
				: "Unrecognized contact preference.",
	});
}
