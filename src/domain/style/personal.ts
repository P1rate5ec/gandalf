import { redactCardNumbers } from "../safety/index.js";
import { inVocabulary } from "./vocabulary.js";

/*
 * Customer data out, before anything is learned (D-155). The words a style is learned from pass
 * through here first; what comes out holds placeholders where a name, a number, an address, an
 * email, a link or a card number was. Learning then keeps only greeting and closing shapes,
 * counts, and phrases made of common words (vocabulary.ts), so even what this misses is dropped.
 */

export const PLACEHOLDERS = [
	"{name}",
	"{number}",
	"{email}",
	"{link}",
	"{address}",
	"{card}",
] as const;

/** Words that are capitalised mid-sentence and are not a person: kept as they are. */
const KEEP_CAPITALISED = new Set([
	"I",
	"I'm",
	"I'll",
	"I've",
	"I'd",
	"OK",
	"STOP",
	"Monday",
	"Tuesday",
	"Wednesday",
	"Thursday",
	"Friday",
	"Saturday",
	"Sunday",
	"January",
	"February",
	"March",
	"April",
	"June",
	"July",
	"August",
	"September",
	"October",
	"November",
	"December",
]);

const STREET =
	/\{number\}(?:\s+[\p{L}'.-]+){1,4}?\s+(?:street|st|avenue|ave|road|rd|drive|dr|lane|ln|court|ct|crescent|cres|boulevard|blvd|way|place|pl|terrace|circle|cir|highway|hwy|parkway|pkwy|trail|row)\b\.?/giu;

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The name parts worth looking for: letters only, two or more. */
export function nameParts(
	names: readonly (string | null | undefined)[],
): string[] {
	const parts = new Set<string>();
	for (const name of names)
		for (const part of (name ?? "").split(/[\s,.'-]+/u))
			if (/^\p{L}{2,}$/u.test(part)) parts.add(part);
	return [...parts];
}

/**
 * The text with customer data replaced by placeholders. `names` are the people the message is to
 * or about (their parts are removed wherever they appear, any case); any other capitalised word in
 * the middle of a sentence is taken for a name too, unless it is a common word ("Cheers").
 */
export function stripPersonal(
	input: string,
	names: readonly (string | null | undefined)[] = [],
): string {
	let text = input.normalize("NFC").replace(/\r\n?/g, "\n");
	const card = redactCardNumbers(text);
	if (card.redactions > 0)
		text = card.text
			.split("[card number removed]")
			.join("{card}")
			.split("[security code removed]")
			.join("{card}");
	text = text
		.replace(/[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.\p{L}{2,}/gu, "{email}")
		.replace(/\b(?:https?:\/\/|www\.)\S+/giu, "{link}")
		.replace(
			/\b[\p{L}\p{N}-]+\.(?:com|ca|net|org|io|co|us|uk|info|biz)\b\S*/giu,
			"{link}",
		)
		// Canadian and UK style postal codes, then every run of digits (prices, times, phones).
		.replace(/\b[A-Z]\d[A-Z]\s?\d[A-Z]\d\b/giu, "{number}")
		.replace(
			/[$€£¥]?\s?\p{N}[\p{N},.:/()\s-]*\p{N}(?:\s?(?:am|pm|%))?/giu,
			"{number}",
		)
		.replace(/[$€£¥]?\p{N}(?:\s?(?:am|pm|%))?/giu, "{number}")
		.replace(/\+\{number\}/g, "{number}")
		.replace(STREET, "{address}");
	for (const part of nameParts(names))
		text = text.replace(
			new RegExp(`(?<![\\p{L}{])${escapeRegExp(part)}(?![\\p{L}}])`, "giu"),
			"{name}",
		);
	// A capitalised word that does not start a sentence or a line is taken for a name.
	text = text.replace(
		/(?<=[^\s.!?\n]\s+|[,;:]\s*)(\p{Lu}[\p{L}'’-]*)/gu,
		(word: string) =>
			KEEP_CAPITALISED.has(word) || inVocabulary(word.toLowerCase())
				? word
				: "{name}",
	);
	return text.replace(/\{name\}(?:\s+\{name\})+/g, "{name}");
}

/** Whether a short owner-typed setting (a greeting, a phrase) holds anything that is not style. */
export function holdsPersonal(text: string): boolean {
	return (
		/\p{N}/u.test(text) ||
		/@|https?:|www\.|\.(?:com|ca|net|org)\b/i.test(text) ||
		redactCardNumbers(text).redactions > 0
	);
}
