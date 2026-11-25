import {
	extractMoneyAndPercentClaims,
	findSpelledNumbers,
	normalizeSpokenText,
} from "../safety/index.js";
import { plainlySaid } from "./plainly_said.js";

/**
 * "The model never sets a price": an amount that is not in the price book has to be in the
 * owner's own words. The model hands over an excerpt; this says whether the owner really said
 * it and whether it states the amount where he said it: the message around the excerpt counts
 * (plainly_said.ts). A wording filter, not an understanding of meaning: the owner still approves
 * the document with its total read out.
 */

export const MAX_EXCERPT = 300;
/** Words that stand in more places than this point at none of them. */
const MAX_PLACES = 50;

/** One space between words, one line break where there was one; the same length as `flat`. */
const shaped = (text: string) =>
	normalizeSpokenText(text)
		.toLowerCase()
		.replace(/\s+/g, (gap) => (gap.includes("\n") ? "\n" : " "))
		.trim();
const flat = (text: string) => shaped(text).replaceAll("\n", " ");
const INSIDE_WORD = /[\p{L}\p{N}]/u;

/** Where an excerpt stands in a message: what is around it can deny it. */
export interface Quote {
	/** The whole message. */
	readonly text: string;
	readonly from: number;
	readonly to: number;
}

const quoteOf = (words: string): Quote => {
	const text = shaped(words);
	return { text, from: 0, to: text.length };
};

/** Every place where the excerpt stands in one of the messages, whole words, word for word. */
export function quotesIn(excerpt: string, said: readonly string[]): Quote[] {
	const words = flat(excerpt);
	if (words === "" || words.length > MAX_EXCERPT) return [];
	return said.flatMap((message) => {
		const full = shaped(message);
		const text = full.replaceAll("\n", " ");
		const out: Quote[] = [];
		for (
			let at = text.indexOf(words);
			at >= 0;
			at = text.indexOf(words, at + 1)
		) {
			const before = text[at - 1] ?? " ";
			const after = text.slice(at + words.length);
			const cutBefore =
				INSIDE_WORD.test(before) ||
				(/\d/.test(words[0] ?? "") && /[\d][.,]$/.test(text.slice(0, at)));
			const cutAfter =
				INSIDE_WORD.test(after[0] ?? " ") ||
				(/\d$/.test(words) && /^[.,]\d/.test(after));
			if (!cutBefore && !cutAfter && out.length <= MAX_PLACES)
				out.push({ text: full, from: at, to: at + words.length });
		}
		return out;
	});
}

/** The excerpt stands in one of the owner's messages, whole words, word for word. */
export const quotedFrom = (excerpt: string, said: readonly string[]): boolean =>
	quotesIn(excerpt, said).length > 0;

const OTHER_MONEY: Readonly<Record<string, RegExp>> = {
	USD: /\b(?:usd|u\.s\.|us dollars?|american dollars?)/i,
	CAD: /\b(?:cad|cdn|canadian dollars?)/i,
	EUR: /€|\beuros?\b|\beur\b/i,
	GBP: /£|\bgbp\b|\bquid\b|\bpounds sterling\b/i,
	AUD: /\b(?:aud|australian dollars?)/i,
	JPY: /¥|\b(?:jpy|yen)\b/i,
};

/** A different currency is named, so the amount is not one of ours. */
const otherCurrency = (text: string, currency: string): boolean =>
	Object.entries(OTHER_MONEY).some(
		([code, pattern]) => code !== currency && pattern.test(text),
	);

interface Place {
	readonly from: number;
	readonly to: number;
}

/** Where the words hold exactly this amount, in digits or spelled out. */
function amountsAt(
	excerpt: string,
	amount_minor: number,
	currency: string,
): Place[] {
	const text = normalizeSpokenText(excerpt);
	if (otherCurrency(text, currency)) return [];
	const marked = extractMoneyAndPercentClaims(excerpt).filter(
		(claim) => claim.kind === "money",
	);
	/* A marked amount decides: a bare number beside it is a size or a count. */
	if (marked.length > 0)
		return marked.flatMap((claim) =>
			claim.amount_cents === amount_minor
				? [{ from: claim.start, to: claim.end }]
				: [],
		);
	const out: Place[] = [];
	for (const match of text.matchAll(
		/(?<![\d.,])(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?(k)?(?![\d%]|\s*percent)/gi,
	)) {
		const digits = `${(match[1] ?? "").replaceAll(",", "")}${(match[2] ?? "").padEnd(2, "0")}`;
		const factor = match[3] === undefined ? 1n : 1000n;
		if (BigInt(digits) * factor === BigInt(amount_minor))
			out.push({ from: match.index, to: match.index + match[0].length });
	}
	for (const n of findSpelledNumbers(text))
		if (n.value * 100 === amount_minor) out.push({ from: n.start, to: n.end });
	return out;
}

/** The words hold this amount, stated or not: someone else's words, which only a record keeps. */
export const holdsAmount = (
	excerpt: string,
	amount_minor: number,
	currency: string,
): boolean => amountsAt(excerpt, amount_minor, currency).length > 0;

const straight = (text: string) =>
	text.replace(/[`\u2018\u2019\u201b\u2032\u02bc]/g, "'");

const NOT = String.raw`\b(?:not|no|never|isn'?t|aren'?t|wasn'?t)\s+(?:a\s+|any\s+)?`;
const NO_TAX =
	/\b(?:no|without|don'?t (?:charge|add)(?: any)?|do not (?:charge|add)(?: any)?|zero) (?:sales )?tax\b|\bnot taxable\b|\bnon-?taxable\b|\bzero[- ]rated\b|\b(?:tax[- ]?)?exempt\b|\btax[- ]free\b/g;
const TAX =
	/\b(?:plus|with|add|charge|and) (?:the )?(?:sales )?tax\b|\btaxable\b|\bnormal tax\b|\bstandard tax\b/g;
const NOT_EXEMPT = new RegExp(`${NOT}(?:tax[- ]?)?(?:exempt|free)\\b`, "g");
const ABOUT_TAX = /\b(?:tax\w*|exempt|zero[- ]rated)\b/;

/** Its own "no" or "not" is gone, that it is about tax is not. */
const blank = (text: string, pattern: RegExp) =>
	text.replace(pattern, (found) => "tax".padEnd(found.length));
const without = (text: string, pattern: RegExp) =>
	text.replace(pattern, (found) => " ".repeat(found.length));

/** In every place where he said these words, what `places` finds in them is stated. */
function statedIn(
	words: string | readonly Quote[],
	places: (excerpt: string) => readonly Place[],
): boolean {
	const quotes = typeof words === "string" ? [quoteOf(words)] : words;
	return (
		quotes.length > 0 &&
		quotes.length <= MAX_PLACES &&
		quotes.every(({ text, from, to }) => {
			const found = places(text.slice(from, to).replaceAll("\n", " "));
			const about = blank(blank(straight(text), NOT_EXEMPT), NO_TAX);
			return (
				found.length > 0 &&
				found.every((place) =>
					plainlySaid(
						about,
						{ from: from + place.from, to: from + place.to },
						ABOUT_TAX,
					),
				)
			);
		})
	);
}

/** The owner's words state exactly this amount, and neither deny it nor ask about it. */
export const statesAmount = (
	words: string | readonly Quote[],
	amount_minor: number,
	currency: string,
): boolean =>
	statedIn(words, (excerpt) => amountsAt(excerpt, amount_minor, currency));

/** The same for a percentage (a percent word or sign is needed). */
export const statesPercent = (
	words: string | readonly Quote[],
	bps: number,
): boolean =>
	statedIn(words, (excerpt) =>
		extractMoneyAndPercentClaims(excerpt).flatMap((claim) =>
			claim.kind === "percent" && claim.bps === bps
				? [{ from: claim.start, to: claim.end }]
				: [],
		),
	);

const placesOf = (text: string, pattern: RegExp): Place[] =>
	[...text.matchAll(pattern)].map((m) => ({
		from: m.index,
		to: m.index + m[0].length,
	}));

/**
 * The words name this tax class plainly, wherever he said them. Words that say both, deny one or
 * ask, or that cut what he said of tax in two, name neither.
 */
export function statesTaxClass(
	words: string | readonly Quote[],
	tax_class: "standard" | "exempt",
): boolean {
	const quotes = typeof words === "string" ? [quoteOf(words)] : words;
	return (
		quotes.length > 0 &&
		quotes.length <= MAX_PLACES &&
		quotes.every((quote) => {
			const text = straight(quote.text.replaceAll("\n", " "));
			const around = straight(quote.text);
			const denied = placesOf(text, NOT_EXEMPT);
			const inDenied = (p: Place) =>
				denied.some((d) => p.from < d.to && p.to > d.from);
			const exempt = placesOf(text, NO_TAX).filter((p) => !inDenied(p));
			const left = without(without(text, NOT_EXEMPT), NO_TAX);
			const taxed = [...denied, ...placesOf(left, TAX)];
			const touching = (p: Place) => p.from < quote.to && p.to > quote.from;
			const inside = (p: Place) => p.from >= quote.from && p.to <= quote.to;
			if ([...exempt, ...taxed].some((p) => touching(p) && !inside(p)))
				return false;
			const named = {
				exempt: exempt.filter(inside),
				standard: taxed.filter(inside),
			};
			const about = blank(blank(around, NO_TAX), NOT_EXEMPT);
			return (
				named[tax_class].length > 0 &&
				named[tax_class === "exempt" ? "standard" : "exempt"].length === 0 &&
				named[tax_class].every((p) => plainlySaid(about, p))
			);
		})
	);
}
