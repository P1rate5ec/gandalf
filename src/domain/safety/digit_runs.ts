import { CARD_REDACTION_MARK } from "./redact_card_numbers.js";

/*
 * Digits as callers, transcribers and read-backs write them ("4111", "four one", "four111",
 * "double four"), and the runs they make. One reader for every rule that joins digits.
 */

export const MAX_GAP_CHARS = 24;
export const DIGIT_WORD =
	"zero|oh|one|two|three|four|five|six|seven|eight|nine";
export const FILLER = "uh|um|er|ah|hmm";
export const SEPARATOR = "dash|hyphen|slash|dot|and|then|space|comma";
/** One character or one word at a time: a repeat inside this repeat takes exponential time (S-2). */
export const GAP = String.raw`(?:[\s.,/\-!?]|\b(?:${SEPARATOR}|${FILLER})\b)*`;

const TOKEN = new RegExp(
	String.raw`\b(?:double|triple)\s+(?:${DIGIT_WORD})\b|(?:${DIGIT_WORD})+\d+|\d+(?:${DIGIT_WORD})+|\b(?:${DIGIT_WORD})\b|\d+`,
	"gi",
);

export const WORD_DIGIT: Readonly<Record<string, string>> = {
	zero: "0",
	oh: "0",
	one: "1",
	two: "2",
	three: "3",
	four: "4",
	five: "5",
	six: "6",
	seven: "7",
	eight: "8",
	nine: "9",
};

export interface DigitToken {
	readonly start: number;
	readonly end: number;
	readonly digits: string;
}

export interface DigitRun extends DigitToken {
	readonly tokens: readonly DigitToken[];
}

function wordsOf(raw: string): string[] {
	return [
		...raw
			.toLowerCase()
			.matchAll(/zero|oh|one|two|three|four|five|six|seven|eight|nine/g),
	].map((match) => WORD_DIGIT[match[0]] ?? "");
}

function digitsOfToken(raw: string): string {
	const text = raw.toLowerCase().replace(/\s+/g, " ");
	const repeat = text.startsWith("triple ")
		? 3
		: text.startsWith("double ")
			? 2
			: 1;
	const word = text.replace(/^(?:double|triple) /, "");
	if (/^\d+$/.test(word) && repeat === 1) return word;
	const gluedHead = word.match(
		/^((?:zero|oh|one|two|three|four|five|six|seven|eight|nine)+)(\d+)$/,
	);
	if (gluedHead?.[1] !== undefined && gluedHead[2] !== undefined)
		return `${wordsOf(gluedHead[1]).join("")}${gluedHead[2]}`;
	const gluedTail = word.match(
		/^(\d+)((?:zero|oh|one|two|three|four|five|six|seven|eight|nine)+)$/,
	);
	if (gluedTail?.[1] !== undefined && gluedTail[2] !== undefined)
		return `${gluedTail[1]}${wordsOf(gluedTail[2]).join("")}`;
	const one = WORD_DIGIT[word];
	return one === undefined ? "" : one.repeat(repeat);
}

/** Digit runs in `text`, joined across separators and fillers of at most 24 characters. */
export function digitRuns(text: string): DigitRun[] {
	const runs: DigitRun[] = [];
	const gap = new RegExp(`^${GAP}$`, "i");
	for (const match of text.matchAll(TOKEN)) {
		const digits = digitsOfToken(match[0]);
		if (digits === "") continue;
		const token = {
			start: match.index,
			end: match.index + match[0].length,
			digits,
		};
		const previous = runs[runs.length - 1];
		const between =
			previous === undefined ? "" : text.slice(previous.end, token.start);
		if (
			previous !== undefined &&
			between.length <= MAX_GAP_CHARS &&
			gap.test(between)
		)
			runs[runs.length - 1] = {
				start: previous.start,
				end: token.end,
				digits: previous.digits + digits,
				tokens: [...previous.tokens, token],
			};
		else runs.push({ ...token, tokens: [token] });
	}
	return runs;
}

/** Nothing but digit material: a keypad entry ("453#"), or "4111" on its own. */
export function digitOnly(text: string): boolean {
	if (text.trim() === "") return false;
	const stripped = text
		.replace(TOKEN, "")
		.replace(
			new RegExp(
				String.raw`[\s.,/\-!?*#]+|\b(?:${SEPARATOR}|${FILLER})\b`,
				"gi",
			),
			"",
		);
	return stripped.trim() === "";
}

/** Every digit run in `text` replaced by the card mark. */
export function redactDigitRuns(text: string): string {
	const mark = CARD_REDACTION_MARK.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	return text
		.replace(TOKEN, (token) =>
			digitsOfToken(token) === "" ? token : CARD_REDACTION_MARK,
		)
		.replace(
			new RegExp(String.raw`(?:${mark})(?:[\s.,/\-!?]+${mark})+`, "g"),
			CARD_REDACTION_MARK,
		)
		.replace(/\s+/g, " ")
		.trim();
}
