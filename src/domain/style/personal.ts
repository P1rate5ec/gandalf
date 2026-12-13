import { redactCardNumbers } from "../safety/index.js";
import { inVocabulary } from "./vocabulary.js";

/*
 * Customer data out, before anything is learned (D-155). The words a style is learned from pass
 * through here first; what comes out holds placeholders where a name, a number, an address, an
 * email, a link or a card number was. Learning then keeps only greeting and closing shapes,
 * counts, and phrases made of common words (vocabulary.ts), so even what this misses is dropped.
 *
 * Review F-10 (2026-12-13, D-161): the privacy guarantee rests on that vocabulary filter, not on
 * this function. This catches what is cheap to catch: names given or capitalised mid-sentence,
 * digits, postal codes, street addresses with a number, emails, links, cards, phone numbers spelled
 * out as seven or more number words ("four one six five five five ..."), and emails said aloud
 * ("bob dot smith at gmail dot com"). It does not catch lower-case names ("hi bob", "mary jones")
 * or a street named without a number ("elm street"); tests/unit/style/personal.test.ts holds those
 * cases against extractFeatures so a wider vocabulary or greeting cannot let them through.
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

/** Seven or more number words in a row: a phone number read out. */
const SPELLED_NUMBER =
	/\b(?:(?:zero|oh|one|two|three|four|five|six|seven|eight|nine|double|triple|\{number\})(?:[\s,.-]+|$)){7,}/giu;
const NUMBER_WORDS =
	/\b(?:zero|oh|one|two|three|four|five|six|seven|eight|nine|double|triple)\b/iu;

/**
 * An email said aloud: name (dot name...) at domain dot tld. The "dot" chains are bounded (at most
 * eight on either side): unbounded, a long "x dot y dot ..." run with no "at" was rescanned from
 * every word, quadratic in the length (re-review N-6, D-163); bounded, each start looks at a few
 * words only.
 */
const SPOKEN_EMAIL =
	/\b[\p{L}\p{N}_-]{1,64}(?:\s+dot\s+[\p{L}\p{N}_-]{1,64}){0,8}\s+at\s+[\p{L}\p{N}-]{1,64}(?:\s+dot\s+[\p{L}\p{N}-]{1,64}){1,8}\b/giu;

/**
 * The longest text stripped (re-review N-6, D-163). Learned text is shorter today (samples 2000
 * characters, message bodies 4000); anything longer is not learned from at all: the result is
 * empty, so no caller can block the process on a huge input.
 */
export const PERSONAL_TEXT_MAX = 8000;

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
 * Text longer than PERSONAL_TEXT_MAX gives "" (nothing to learn from).
 */
export function stripPersonal(
	input: string,
	names: readonly (string | null | undefined)[] = [],
): string {
	if (input.length > PERSONAL_TEXT_MAX) return "";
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
		.replace(SPOKEN_EMAIL, "{email}")
		// A currency sign may stand apart from its number; the space before a number is kept.
		.replace(
			/(?:[$€£¥]\s?)?\p{N}[\p{N},.:/()\s-]*\p{N}(?:\s?(?:am|pm|%))?/giu,
			"{number}",
		)
		.replace(/(?:[$€£¥]\s?)?\p{N}(?:\s?(?:am|pm|%))?/giu, "{number}")
		.replace(/\+\{number\}/g, "{number}")
		.replace(SPELLED_NUMBER, (run: string) => {
			const trailing = /[\s,.-]+$/u.exec(run)?.[0] ?? "";
			// Only a run that has number words in it (not seven numbers apart: those are already gone).
			return NUMBER_WORDS.test(run) ? `{number}${trailing}` : run;
		})
		.replace(/\{number\}(?:\s+\{number\})+/g, "{number}")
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
