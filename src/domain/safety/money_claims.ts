import {
	exactScaledInteger,
	isPrecededByPoint,
	type SpokenClaim,
	wordAfter,
} from "./claim_types.js";
import { findSpelledNumbers, type SpelledNumber } from "./number_words.js";

type MoneyUnit = "dollars" | "cents";
type RawMoney = {
	raw: string;
	start: number;
	end: number;
	amount_cents: number | null;
	unit: MoneyUnit;
};

const NUMBER = String.raw`(?<![\d.,])(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?`;
const MULTIPLIER = String.raw`(?:(k)(?![a-z])|\s*(thousand|million|hundred)\b)`;
const SYMBOL_AMOUNT = new RegExp(
	String.raw`(?:[$€£¥]\s?|\b(?:usd|cad|cdn|eur|gbp|aud)\s?)${NUMBER}${MULTIPLIER}?`,
	"gi",
);
const NATIONAL = String.raw`(?:(?:canadian|us|u\.s\.|american|australian|cdn)\s+)?`;
const WORD_AMOUNT = new RegExp(
	String.raw`${NUMBER}${MULTIPLIER}?\s*-?\s*(?:${NATIONAL}(dollars?|bucks?|grand|usd|cad|cdn|eur|euros?|gbp|aud|quid|yen|loonies|loonie|toonies|toonie|cents?|pounds?)(?![a-z])|([¢$€£¥]))`,
	"gi",
);
const SPELLED_CURRENCY_WORDS = `${NATIONAL}(?:dollars?|bucks?|euros?|cents?|grand|quid|yen|pounds?)`;
/** "50 pounds" is money unless the sentence talks about weight. */
const WEIGHT_CUE =
	/\b(?:weigh|weighs|weighed|weight|heavy|heavier|lighter|bag|bags|sack|sacks|load|lbs?|kg|kilos?)\b/i;
/** Vague amounts: a claim whose value cannot be verified (null), or a fixed idiom. */
const VAGUE_AMOUNTS: readonly { pattern: RegExp; cents: number | null }[] = [
	{
		pattern:
			/\b(?:a\s+)?(?:couple|few|several)\s+(?:of\s+)?(?:hundred|thousand|grand|bucks|dollars)\b/gi,
		cents: null,
	},
	{ pattern: /\bhundreds\s+of\s+(?:dollars|bucks)\b/gi, cents: null },
	{ pattern: /\bthousands\s+of\s+(?:dollars|bucks)\b/gi, cents: null },
	{
		pattern: /\ba\s+buck(?!\s+(?:fifty|twenty|ninety|[a-z]+ty))\b/gi,
		cents: 100,
	},
	{ pattern: /\ba\s+buck\s+fifty\b/gi, cents: 150 },
	{
		pattern: /\ba\s+buck\s+(?:twenty|ninety|[a-z]+ty)(?:[\s-][a-z]+)?\b/gi,
		cents: null,
	},
	{ pattern: /\b(?:a|one)\s+(?:loonie|toonie)\b/gi, cents: null },
];

function multiplierOf(
	kMark: string | undefined,
	word: string | undefined,
): bigint {
	if (kMark) return 1000n;
	switch (word?.toLowerCase()) {
		case "thousand":
			return 1000n;
		case "million":
			return 1_000_000n;
		case "hundred":
			return 100n;
		default:
			return 1n;
	}
}

function digitMoney(text: string): RawMoney[] {
	const found: RawMoney[] = [];
	for (const m of text.matchAll(SYMBOL_AMOUNT)) {
		const [raw, whole, fraction, kMark, word] = m;
		if (whole === undefined) continue;
		found.push({
			raw,
			start: m.index,
			end: m.index + raw.length,
			amount_cents: exactScaledInteger(
				whole,
				fraction,
				multiplierOf(kMark, word),
				100n,
			),
			unit: "dollars",
		});
	}
	for (const m of text.matchAll(WORD_AMOUNT)) {
		const [raw, whole, fraction, kMark, word, currency, cent] = m;
		if (whole === undefined) continue;
		const name = (currency ?? cent ?? "").toLowerCase();
		if (name.startsWith("pound") && WEIGHT_CUE.test(text)) continue;
		const isCents = name.startsWith("cent") || name === "¢";
		const grand = name === "grand" ? 1000n : 1n;
		const multiplier = multiplierOf(kMark, word) * grand;
		const unverifiable = name.startsWith("loonie") || name.startsWith("toonie");
		found.push({
			raw,
			start: m.index,
			end: m.index + raw.length,
			amount_cents: unverifiable
				? null
				: exactScaledInteger(whole, fraction, multiplier, isCents ? 1n : 100n),
			unit: isCents ? "cents" : "dollars",
		});
	}
	return found;
}

function spelledMoney(text: string): RawMoney[] {
	const pieces = findSpelledNumbers(text);
	const found: RawMoney[] = [];
	const consumed = new Set<number>();
	pieces.forEach((piece, index) => {
		if (consumed.has(index)) return;
		const currency = wordAfter(text, piece.end, SPELLED_CURRENCY_WORDS);
		if (!currency) return;
		const name = currency.word.toLowerCase().replace(/^.*\s/, "");
		if (name.startsWith("pound") && WEIGHT_CUE.test(text)) return;
		const isCents = name.startsWith("cent");
		const previous = pieces[index - 1];
		if (
			!isCents &&
			name !== "grand" &&
			isColloquialPair(text, previous, piece) &&
			previous
		) {
			consumed.add(index - 1);
			const dropped = found.findIndex((item) => item.start === previous.start);
			if (dropped >= 0) found.splice(dropped, 1);
			found.push({
				raw: text.slice(previous.start, currency.end),
				start: previous.start,
				end: currency.end,
				amount_cents: previous.value * 100 + piece.value,
				unit: "dollars",
			});
			return;
		}
		const unknownDecimal = isPrecededByPoint(text, piece.start);
		const base = name === "grand" ? piece.value * 1000 : piece.value;
		found.push({
			raw: text.slice(piece.start, currency.end),
			start: piece.start,
			end: currency.end,
			amount_cents: unknownDecimal ? null : isCents ? base : base * 100,
			unit: isCents ? "cents" : "dollars",
		});
	});
	for (const m of text.matchAll(/\ba grand\b/gi)) {
		found.push({
			raw: m[0],
			start: m.index,
			end: m.index + m[0].length,
			amount_cents: 100_000,
			unit: "dollars",
		});
	}
	for (const { pattern, cents } of VAGUE_AMOUNTS) {
		for (const m of text.matchAll(pattern)) {
			found.push({
				raw: m[0],
				start: m.index,
				end: m.index + m[0].length,
				amount_cents: cents,
				unit: "dollars",
			});
		}
	}
	return found;
}

/** "twelve fifty dollars": two adjacent pieces, 1..99 then 10..99, read as dollars and cents. */
function isColloquialPair(
	text: string,
	first: SpelledNumber | undefined,
	second: SpelledNumber,
): boolean {
	return (
		first !== undefined &&
		first.value >= 1 &&
		first.value <= 99 &&
		second.value >= 10 &&
		second.value <= 99 &&
		/^\s+$/.test(text.slice(first.end, second.start))
	);
}

function withoutOverlaps(items: RawMoney[]): RawMoney[] {
	const sorted = [...items].sort((a, b) => a.start - b.start || b.end - a.end);
	const kept: RawMoney[] = [];
	for (const item of sorted) {
		const last = kept[kept.length - 1];
		if (!last || item.start >= last.end) kept.push(item);
	}
	return kept;
}

/** "12 dollars and 50 cents" is one claim of 1250 cents. */
function mergeDollarsAndCents(text: string, items: RawMoney[]): RawMoney[] {
	const merged: RawMoney[] = [];
	for (const item of items) {
		const last = merged[merged.length - 1];
		if (
			last &&
			last.unit === "dollars" &&
			item.unit === "cents" &&
			last.amount_cents !== null &&
			item.amount_cents !== null &&
			item.amount_cents < 100 &&
			/^\s*(?:,\s*)?(?:and\s+)?$/i.test(text.slice(last.end, item.start))
		) {
			merged[merged.length - 1] = {
				raw: text.slice(last.start, item.end),
				start: last.start,
				end: item.end,
				amount_cents: last.amount_cents + item.amount_cents,
				unit: "dollars",
			};
			continue;
		}
		merged.push(item);
	}
	return merged;
}

/** Expects text already passed through normalizeSpokenText (extract_claims does it). */
export function extractMoneyClaims(text: string): SpokenClaim[] {
	const items = mergeDollarsAndCents(
		text,
		withoutOverlaps([...digitMoney(text), ...spelledMoney(text)]),
	);
	return items.map((item) => ({
		kind: "money",
		raw: item.raw,
		start: item.start,
		end: item.end,
		amount_cents: item.amount_cents,
	}));
}
