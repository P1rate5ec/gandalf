import {
	exactScaledInteger,
	isPrecededByPoint,
	type SpokenClaim,
	wordAfter,
} from "./claim_types.js";
import { findSpelledNumbers } from "./number_words.js";

const DIGIT_PERCENT =
	/(?<![\d.])(\d+)(?:\.(\d+))?\s*-?\s*(?:%|(?:percent|per[\s-]*cent|pc|pct)(?![a-z]))/gi;
const FRACTION_OFF: readonly { pattern: RegExp; bps: number }[] = [
	{ pattern: /\b(?:a\s+)?half[\s-]+(?:off|price)\b/gi, bps: 5000 },
	{ pattern: /\b(?:a\s+)?quarter\s+off\b/gi, bps: 2500 },
	{ pattern: /\bthree[\s-]+quarters\s+off\b/gi, bps: 7500 },
	{ pattern: /\b(?:a\s+)?fifth\s+off\b|\boff\s+a\s+fifth\b/gi, bps: 2000 },
	{ pattern: /\b(?:a\s+)?tenth\s+off\b|\boff\s+a\s+tenth\b/gi, bps: 1000 },
	{ pattern: /\boff\s+a\s+quarter\b/gi, bps: 2500 },
	{ pattern: /\boff\s+(?:a\s+)?half\b/gi, bps: 5000 },
];
/** Fractions whose basis points are not an integer: always unverifiable (null). */
const UNVERIFIABLE_OFF =
	/\b(?:a\s+|one\s+)?third\s+off\b|\btwo[\s-]+thirds\s+off\b|\boff\s+a\s+third\b/gi;

export function extractPercentClaims(text: string): SpokenClaim[] {
	const claims: SpokenClaim[] = [];
	for (const m of text.matchAll(DIGIT_PERCENT)) {
		const [raw, whole, fraction] = m;
		if (whole === undefined) continue;
		claims.push({
			kind: "percent",
			raw,
			start: m.index,
			end: m.index + raw.length,
			bps: exactScaledInteger(whole, fraction, 1n, 100n),
		});
	}
	for (const piece of findSpelledNumbers(text)) {
		const word = wordAfter(text, piece.end, "percent|per[\\s-]*cent|pc|pct");
		if (!word) continue;
		claims.push({
			kind: "percent",
			raw: text.slice(piece.start, word.end),
			start: piece.start,
			end: word.end,
			bps: isPrecededByPoint(text, piece.start) ? null : piece.value * 100,
		});
	}
	for (const { pattern, bps } of FRACTION_OFF) {
		for (const m of text.matchAll(pattern)) {
			claims.push({
				kind: "percent",
				raw: m[0],
				start: m.index,
				end: m.index + m[0].length,
				bps,
			});
		}
	}
	for (const m of text.matchAll(UNVERIFIABLE_OFF)) {
		claims.push({
			kind: "percent",
			raw: m[0],
			start: m.index,
			end: m.index + m[0].length,
			bps: null,
		});
	}
	return claims;
}
