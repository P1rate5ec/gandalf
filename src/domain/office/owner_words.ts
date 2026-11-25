import {
	extractMoneyAndPercentClaims,
	findSpelledNumbers,
	normalizeSpokenText,
} from "../safety/index.js";
import { plainlySaid } from "./plainly_said.js";
import {
	amountsOf,
	isAboutItem,
	isAboutSame,
	isPriceStatement,
	type Kind,
	takenBackBy,
	thingPriced,
} from "./price_statement.js";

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
	/** Which of his messages, oldest first, and what he said after it. */
	readonly message: number;
	readonly later: readonly string[];
}

const quoteOf = (words: string): Quote => {
	const text = shaped(words);
	return { text, from: 0, to: text.length, message: 0, later: [] };
};

/** Each message whole. `said` is oldest first. */
export const wholeMessages = (said: readonly string[]): Quote[] =>
	said.map((words, message) => ({
		...quoteOf(words),
		message,
		later: said.slice(message + 1),
	}));

/**
 * Every place where the excerpt stands in one of the messages (oldest first), whole words, word
 * for word.
 */
export function quotesIn(excerpt: string, said: readonly string[]): Quote[] {
	const words = flat(excerpt);
	if (words === "" || words.length > MAX_EXCERPT) return [];
	return said.flatMap((spoken, message) => {
		const full = shaped(spoken);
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
				out.push({
					text: full,
					from: at,
					to: at + words.length,
					message,
					later: said.slice(message + 1),
				});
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

/** One group for each message of his, newest first. */
function byMessage(words: string | readonly Quote[]): Quote[][] {
	const quotes = typeof words === "string" ? [quoteOf(words)] : words;
	const groups = new Map<number, Quote[]>();
	for (const q of quotes)
		groups.set(q.message, [...(groups.get(q.message) ?? []), q]);
	return [...groups.entries()]
		.sort(([a], [b]) => b - a)
		.flatMap(([, group]) => (group.length > MAX_PLACES ? [] : [group]));
}

const around = (text: string) =>
	blank(blank(straight(text), NOT_EXEMPT), NO_TAX);

/**
 * Where a message of his states what `places` finds in the words: in each place of that message
 * where the words stand, and nothing he said later takes it back.
 */
function statedAt(
	words: string | readonly Quote[],
	kind: Kind,
	value: number,
	item: string,
	places: (excerpt: string) => readonly Place[],
): { quote: Quote; place: Place }[] {
	for (const group of byMessage(words)) {
		const found = group.flatMap((quote) => {
			const in_it = places(
				quote.text.slice(quote.from, quote.to).replaceAll("\n", " "),
			);
			return in_it.length === 0
				? [undefined]
				: in_it.map((p) => ({
						quote,
						place: { from: quote.from + p.from, to: quote.from + p.to },
					}));
		});
		const stated = found.flatMap((one) =>
			one !== undefined &&
			plainlySaid(around(one.quote.text), one.place, ABOUT_TAX) &&
			isPriceStatement(around(one.quote.text), one.place, kind, value, item)
				? [one]
				: [],
		);
		const later = group[0]?.later ?? [];
		if (
			found.length > 0 &&
			stated.length === found.length &&
			!later.some((message, i) =>
				stated.some(({ quote, place }) =>
					takenBackBy(
						around(shaped(message)),
						{
							value,
							kind,
							thing: thingPriced(around(quote.text), place, kind, item),
						},
						i === 0,
					),
				),
			) &&
			!TAKES_ALL_BACK.test(shaped(later[0] ?? ""))
		)
			return stated;
	}
	return [];
}
const TAKES_ALL_BACK =
	/^(?:oh,? )?(?:never ?mind|(?:scratch|strike|forget) (?:that|it))\b/;

/**
 * The owner's words plainly state exactly this amount, and it stands. `item` is what is priced:
 * its own name may stand before the amount with no verb ("deck 500").
 */
export const statesAmount = (
	words: string | readonly Quote[],
	amount_minor: number,
	currency: string,
	item = "",
): boolean => amountStatedAt(words, amount_minor, currency, item).length > 0;

const amountStatedAt = (
	words: string | readonly Quote[],
	amount_minor: number,
	currency: string,
	item: string,
) =>
	statedAt(words, "money", amount_minor, item, (excerpt) =>
		amountsAt(excerpt, amount_minor, currency),
	).filter(({ quote, place }) => isOurs(quote.text, place, currency));

/** The whole amount around the place is in our money. */
function isOurs(text: string, place: Place, currency: string): boolean {
	const whole = amountsOf(text, "money").find(
		(a) => a.from <= place.from && a.to >= place.to,
	);
	return (
		whole !== undefined &&
		!otherCurrency(text.slice(whole.from, whole.to), currency)
	);
}

/** The same for a percentage (a percent word or sign is needed). */
export const statesPercent = (
	words: string | readonly Quote[],
	bps: number,
): boolean =>
	statedAt(words, "percent", bps, "", (excerpt) =>
		extractMoneyAndPercentClaims(excerpt).flatMap((claim) =>
			claim.kind === "percent" && claim.bps === bps
				? [{ from: claim.start, to: claim.end }]
				: [],
		),
	).length > 0;

const placesOf = (text: string, pattern: RegExp): Place[] =>
	[...text.matchAll(pattern)].map((m) => ({
		from: m.index,
		to: m.index + m[0].length,
	}));

/** The price the tax words have to be about. */
export interface Priced {
	readonly quotes: readonly Quote[];
	readonly amount_minor: number;
	readonly currency: string;
	readonly item: string;
}

interface TaxWords {
	readonly exempt: readonly Place[];
	readonly standard: readonly Place[];
	/** The text to read around them: their own "no" is gone. */
	readonly around: string;
}

function taxWords(shaped_text: string): TaxWords {
	const text = straight(shaped_text.replaceAll("\n", " "));
	const denied = placesOf(text, NOT_EXEMPT);
	const left = without(without(text, NOT_EXEMPT), NO_TAX);
	return {
		exempt: placesOf(text, NO_TAX).filter(
			(p) => !denied.some((d) => p.from < d.to && p.to > d.from),
		),
		standard: [...denied, ...placesOf(left, TAX)],
		around: blank(blank(straight(shaped_text), NO_TAX), NOT_EXEMPT),
	};
}

/** What he said later of tax, of this item or of nothing named, is another class or unclear. */
const taxTakenBack = (
	message: string,
	tax_class: "standard" | "exempt",
	item: string,
): boolean => {
	const said = taxWords(shaped(message));
	const about = (p: Place) => item === "" || isAboutItem(said.around, p, item);
	const other = tax_class === "exempt" ? said.standard : said.exempt;
	return (
		other.some(about) ||
		said[tax_class].some((p) => about(p) && !plainlySaid(said.around, p))
	);
};

/**
 * The words name this tax class plainly, wherever in the message he said them, and (with `priced`)
 * of the thing that has that price. Words that say both, deny one or ask, or that cut what he
 * said of tax in two, name neither.
 */
export function statesTaxClass(
	words: string | readonly Quote[],
	tax_class: "standard" | "exempt",
	priced?: Priced,
): boolean {
	const item = priced?.item ?? "";
	const prices =
		priced === undefined
			? []
			: amountStatedAt(
					priced.quotes,
					priced.amount_minor,
					priced.currency,
					item,
				);
	const isOfIt = (quote: Quote, text: string, p: Place): boolean => {
		if (priced === undefined) return true;
		const here = prices.filter((one) => one.quote.message === quote.message);
		return here.length > 0
			? here.every((one) => isAboutSame(text, p, one.place, item))
			: prices.length > 0 && isAboutItem(text, p, item);
	};
	return byMessage(words).some(
		(group) =>
			group.every((quote) => {
				const said = taxWords(quote.text);
				const touching = (p: Place) => p.from < quote.to && p.to > quote.from;
				const inside = (p: Place) => p.from >= quote.from && p.to <= quote.to;
				if (
					[...said.exempt, ...said.standard].some(
						(p) => touching(p) && !inside(p),
					)
				)
					return false;
				const named = said[tax_class].filter(inside);
				const other = said[tax_class === "exempt" ? "standard" : "exempt"];
				return (
					named.length > 0 &&
					!other.some(inside) &&
					named.every(
						(p) => plainlySaid(said.around, p) && isOfIt(quote, said.around, p),
					)
				);
			}) &&
			!(group[0]?.later ?? []).some((m) => taxTakenBack(m, tax_class, item)),
	);
}
