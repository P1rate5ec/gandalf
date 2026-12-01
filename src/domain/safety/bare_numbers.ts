/**
 * R-11b. Bare numbers (no currency marker) that count as money claims: in a sentence
 * that talks about price, or right before a money cue ("each", "for the lot"). A
 * candidate is skipped when it is plainly something else (see `isNotMoney`). Every
 * candidate carries the cent values it could mean (as dollars and as cents) so the guard
 * can accept it when one of them is tool-backed. Deterministic wording filter only; see
 * price_context.ts for the residual risk.
 */
import { exactScaledInteger } from "./claim_types.js";
import { findSpelledNumbers } from "./number_words.js";
import {
	isPriceContext,
	MONEY_CUES_AFTER_NUMBER,
	QUANTITY_UNIT_NOUNS,
} from "./price_context.js";

export type BareNumberClaim = {
	raw: string;
	start: number;
	end: number;
	/** Integer cent readings (as dollars, as cents, as a dollars-and-cents pair). */
	cents_readings: number[];
	/** The plain integer, when it is one (for tool-backed quantities). */
	integer: number | null;
	/** True when nothing after it (only punctuation) or a money cue follows. */
	is_terminal_or_cued: boolean;
};

export type Span = { start: number; end: number };

const MONTHS =
	"jan|january|feb|february|mar|march|apr|april|may|jun|june|jul|july|aug|august|sep|sept|september|oct|october|nov|november|dec|december";
const WEEKDAYS =
	"mon|monday|tue|tues|tuesday|wed|wednesday|thu|thur|thurs|thursday|fri|friday|sat|saturday|sun|sunday";
const IDENTIFIER_WORDS =
	"room|unit|suite|ste|apt|apartment|invoice|sku|number|no|ticket|ref|reference|confirmation|code|zip|postal|extension|ext|exit|highway|hwy|route|channel|qty|quantity|quantity of|press|dial";
const STREET_SUFFIX =
	"street|st|avenue|ave|road|rd|drive|dr|lane|ln|boulevard|blvd|court|ct|way|crescent|cres|place|pl|highway|hwy|parkway|pkwy|terrace|trail|circle|cir|square|sq";

const UNIT_PATTERN = new RegExp(
	String.raw`^[\s-]*(?:(?!(?:per|a|an|the|for|plus|and|or|to|with|in|on|at|is|are|was|total|each|off|more|less|extra)\b)[a-z]+\s+)?(?:${QUANTITY_UNIT_NOUNS.map((n) => n.replace(/\./g, String.raw`\.`).replace(/\s+/g, String.raw`\s+`)).join("|")})(?![a-z])`,
	"i",
);
const DIMENSION = /^\s*(?:by|x)\s*\d/i;
const DIMENSION_BEFORE = /\d\s*(?:by|x)\s*$/i;
const TIME_AFTER =
	/^\s*(?:a\.?m\b\.?|p\.?m\b\.?|o'?clock|in the (?:morning|afternoon|evening)|tonight|sharp)/i;
const ORDINAL_AFTER = /^(?:st|nd|rd|th)\b/i;
const DATE_BEFORE = new RegExp(
	String.raw`\b(?:${MONTHS}|${WEEKDAYS})\.?,?\s+(?:the\s+)?$`,
	"i",
);
const IDENTIFIER_BEFORE = new RegExp(
	String.raw`(?:\b(?:${IDENTIFIER_WORDS})\.?|#)\s*:?\s*$`,
	"i",
);
const YEAR_BEFORE = new RegExp(
	String.raw`\b(?:in|since|from|until|till|year|before|after|${MONTHS})\.?,?\s+(?:\d{1,2},?\s+)?$`,
	"i",
);
const AT_BEFORE = /\b(?:at|until|till|before|after)\s+$/i;
const ADDRESS_AFTER = new RegExp(
	String.raw`^\s+(?:[a-z][\w'.-]*\s+){1,3}(?:${STREET_SUFFIX})\b`,
	"i",
);
const DIGIT_TOKEN = /\d+(?:,\d{3})*(?:\.\d+)?/g;

export type Candidate = BareNumberClaim & { digits: number };

export function digitCandidates(text: string): Candidate[] {
	const found: Candidate[] = [];
	for (const m of text.matchAll(DIGIT_TOKEN)) {
		let raw = m[0];
		const start = m.index;
		const before = text[start - 1] ?? "";
		if (/[\p{L}:/#_-]/u.test(before) || /\d[.,]$/.test(text.slice(0, start)))
			continue;
		let end = start + raw.length;
		let after = text.slice(end);
		if (/^[:/]\d/.test(after) || /^-\d/.test(after)) continue;
		let multiplier = 1n;
		if (/^k(?![a-z])/i.test(after)) {
			multiplier = 1000n;
			raw += after[0];
			end += 1;
			after = text.slice(end);
		} else if (/^\p{L}/u.test(after)) continue;
		const [whole = "", fraction] = m[0].split(".");
		const dollars = exactScaledInteger(whole, fraction, multiplier, 100n);
		const asCents =
			fraction === undefined && multiplier === 1n
				? exactScaledInteger(whole, undefined, 1n, 1n)
				: null;
		found.push({
			raw,
			start,
			end,
			cents_readings: [dollars, asCents].filter(
				(value): value is number => value !== null,
			),
			integer: fraction === undefined && multiplier === 1n ? asCents : null,
			is_terminal_or_cued: false,
			digits: whole.replace(/,/g, "").length,
		});
	}
	return found;
}

export function spelledCandidates(text: string): Candidate[] {
	const pieces = findSpelledNumbers(text);
	const found: Candidate[] = [];
	for (let index = 0; index < pieces.length; index++) {
		const piece = pieces[index];
		if (!piece) continue;
		const next = pieces[index + 1];
		const gap = next ? text.slice(piece.end, next.start) : "";
		const isPair =
			next !== undefined &&
			/^[\s-]+$/.test(gap) &&
			piece.value >= 1 &&
			piece.value <= 99 &&
			next.value >= 10 &&
			next.value <= 99;
		if (isPair && next) {
			found.push({
				raw: text.slice(piece.start, next.end),
				start: piece.start,
				end: next.end,
				cents_readings: [piece.value * 100 + next.value],
				integer: null,
				is_terminal_or_cued: false,
				digits: 4,
			});
			index++;
			continue;
		}
		// A lone "one" is almost always a pronoun ("this one", "one of"); never a claim.
		if (text.slice(piece.start, piece.end).toLowerCase() === "one") continue;
		found.push({
			raw: text.slice(piece.start, piece.end),
			start: piece.start,
			end: piece.end,
			cents_readings: [piece.value * 100, piece.value],
			integer: piece.value,
			is_terminal_or_cued: false,
			digits: String(piece.value).length,
		});
	}
	return found;
}

/** Runs of 3+ numbers separated only by spaces or punctuation, or 7+ digits: phone-like. */
export function phoneLikeSpans(text: string, candidates: Candidate[]): Span[] {
	const sorted = [...candidates].sort((a, b) => a.start - b.start);
	const spans: Span[] = [];
	let run: Candidate[] = [];
	const flush = () => {
		const digits = run.reduce((sum, item) => sum + item.digits, 0);
		const first = run[0];
		const last = run[run.length - 1];
		if (first && last && (run.length >= 3 || (run.length >= 2 && digits >= 7)))
			spans.push({ start: first.start, end: last.end });
		run = [];
	};
	for (const item of sorted) {
		const last = run[run.length - 1];
		if (last && !/^[\s,.()-]{1,3}$/.test(text.slice(last.end, item.start)))
			flush();
		run.push(item);
	}
	flush();
	return spans;
}

export function isNotMoney(text: string, item: Candidate): boolean {
	const before = text.slice(0, item.start);
	const after = text.slice(item.end);
	if (MONEY_CUES_AFTER_NUMBER.test(after)) return false;
	if (UNIT_PATTERN.test(after) || DIMENSION.test(after)) return true;
	if (DIMENSION_BEFORE.test(before)) return true;
	if (ORDINAL_AFTER.test(after) || TIME_AFTER.test(after)) return true;
	if (DATE_BEFORE.test(before) || IDENTIFIER_BEFORE.test(before)) return true;
	if (ADDRESS_AFTER.test(after)) return true;
	const value = item.integer;
	if (
		value !== null &&
		value >= 1900 &&
		value <= 2099 &&
		YEAR_BEFORE.test(before)
	)
		return true;
	if (value !== null && value >= 1 && value <= 12 && AT_BEFORE.test(before))
		return true;
	if (item.digits === 4 && item.integer === null && AT_BEFORE.test(before))
		return true; // "at ten thirty"
	return false;
}

export function overlaps(item: Span, spans: readonly Span[]): boolean {
	return spans.some((span) => item.start < span.end && span.start < item.end);
}

/**
 * Bare numbers that are money claims in `sentence`. `covered` are spans already claimed
 * as money or percentages; a price context is also implied when `covered` is non-empty.
 */
export function findBareNumberClaims(
	sentence: string,
	covered: readonly Span[],
): BareNumberClaim[] {
	const candidates = [
		...digitCandidates(sentence),
		...spelledCandidates(sentence),
	].filter((item) => !overlaps(item, covered));
	if (candidates.length === 0) return [];
	const priceContext = covered.length > 0 || isPriceContext(sentence);
	const phones = phoneLikeSpans(sentence, candidates);
	const claims: BareNumberClaim[] = [];
	for (const item of candidates) {
		if (overlaps(item, phones)) continue;
		const after = sentence.slice(item.end);
		const cued = MONEY_CUES_AFTER_NUMBER.test(after);
		if (!priceContext && !cued) continue;
		if (isNotMoney(sentence, item)) continue;
		const { digits: _digits, ...claim } = item;
		claims.push({
			...claim,
			is_terminal_or_cued: cued || /^[\s.,!?;:)"'’]*$/.test(after),
		});
	}
	return claims.sort((a, b) => a.start - b.start);
}
