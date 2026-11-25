import { isCardShaped } from "./card_brands.js";
import { FILLER, MAX_GAP_CHARS, SEPARATOR, WORD_DIGIT } from "./digit_runs.js";
import { normalizeSpokenText } from "./normalize_text.js";
import { CARD_REDACTION_MARK, passesLuhn } from "./redact_card_numbers.js";

/*
 * N-16: a card number said in pairs ("fifty-four twenty-five ... ninety-nine oh three"), in one
 * input. Ordinary speech is full of tens (an address, a size, a price, a date), so this is narrow:
 * one unbroken run of number words of 13 to 19 digits, passing Luhn, and either the sentence is
 * about a card or the whole run has a known card's shape. Each word is read one way ("fifty-four"
 * is 54; "fifty" is 50), so "fifty four" meaning 50 and 4 is not found. Nothing of it joins the
 * digits of other inputs.
 */

const MIN_DIGITS = 13;
const MAX_DIGITS = 19;
const UNITS = "one|two|three|four|five|six|seven|eight|nine";
const TENS: Readonly<Record<string, string>> = {
	twenty: "2",
	thirty: "3",
	forty: "4",
	fifty: "5",
	sixty: "6",
	seventy: "7",
	eighty: "8",
	ninety: "9",
};
const TEENS: readonly string[] = [
	"ten",
	"eleven",
	"twelve",
	"thirteen",
	"fourteen",
	"fifteen",
	"sixteen",
	"seventeen",
	"eighteen",
	"nineteen",
];
const TOKEN = new RegExp(
	String.raw`\b(?:(${Object.keys(TENS).join("|")})(?:[\s-]+(${UNITS}))?|(${TEENS.join("|")})|(zero|oh|${UNITS})|(\d{1,4}))\b`,
	"gi",
);
const GAP = new RegExp(
	String.raw`^(?:[\s.,/\-]|\b(?:${SEPARATOR}|${FILLER})\b)*$`,
	"i",
);

interface Group {
	start: number;
	end: number;
	digits: string;
	/** Said as tens or a teen. */
	pair: boolean;
}

function groupsIn(text: string): Group[] {
	return [...text.matchAll(TOKEN)].map((match) => {
		const [raw, tens, unit, teen, word, figures] = match.map((part) =>
			part?.toLowerCase(),
		);
		const digits =
			tens !== undefined
				? `${TENS[tens] ?? ""}${WORD_DIGIT[unit ?? ""] ?? "0"}`
				: teen !== undefined
					? String(10 + TEENS.indexOf(teen))
					: word !== undefined
						? (WORD_DIGIT[word] ?? "")
						: (figures ?? "");
		return {
			start: match.index,
			end: match.index + (raw?.length ?? 0),
			digits,
			pair: tens !== undefined || teen !== undefined,
		};
	});
}

function runsIn(text: string): Group[][] {
	const runs: Group[][] = [];
	for (const group of groupsIn(text)) {
		const run = runs.at(-1);
		const last = run?.at(-1);
		const gap = last === undefined ? "" : text.slice(last.end, group.start);
		if (run !== undefined && gap.length <= MAX_GAP_CHARS && GAP.test(gap))
			run.push(group);
		else runs.push([group]);
	}
	return runs;
}

/** The longest, then first, card in one run. */
function cardIn(run: readonly Group[], about: boolean) {
	let best: { start: number; end: number; digits: string } | undefined;
	for (let from = 0; from < run.length; from++) {
		let digits = "";
		let pair = false;
		for (let to = from; to < run.length; to++) {
			const group = run[to];
			const first = run[from];
			if (group === undefined || first === undefined) break;
			digits += group.digits;
			pair ||= group.pair;
			if (digits.length > MAX_DIGITS) break;
			if (!pair || digits.length < MIN_DIGITS) continue;
			const whole = from === 0 && to === run.length - 1;
			if (about ? !passesLuhn(digits) : !whole || !isCardShaped(digits))
				continue;
			if (best === undefined || digits.length > best.digits.length)
				best = { start: first.start, end: group.end, digits };
		}
	}
	return best;
}

/** Card numbers said as tens in `input`, each replaced by the card mark, with their digits. */
export function redactTensCards(
	input: string,
	about: boolean,
): { text: string; cards: string[] } {
	const text = normalizeSpokenText(input);
	const found = runsIn(text).flatMap((run) => cardIn(run, about) ?? []);
	if (found.length === 0) return { text: input, cards: [] };
	let out = "";
	let cursor = 0;
	for (const card of found) {
		out += text.slice(cursor, card.start) + CARD_REDACTION_MARK;
		cursor = card.end;
	}
	return {
		text: out + text.slice(cursor),
		cards: found.map((card) => card.digits),
	};
}
