import {
	extractMoneyAndPercentClaims,
	findSpelledNumbers,
	normalizeSpokenText,
} from "../safety/index.js";

/**
 * "The model never sets a price": an amount that is not in the price book has to be in the
 * owner's own words. The model hands over an excerpt; this says whether the owner really said
 * it and whether it holds the amount. A wording filter, not an understanding of meaning: the
 * owner still approves the document with its total read out.
 */

export const MAX_EXCERPT = 300;

const flat = (text: string) =>
	normalizeSpokenText(text).toLowerCase().replace(/\s+/g, " ").trim();
const INSIDE_WORD = /[\p{L}\p{N}]/u;

/** The excerpt stands in one of the owner's messages, whole words, word for word. */
export function quotedFrom(excerpt: string, said: readonly string[]): boolean {
	const words = flat(excerpt);
	if (words === "" || words.length > MAX_EXCERPT) return false;
	return said.some((message) => {
		const text = flat(message);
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
			if (!cutBefore && !cutAfter) return true;
		}
		return false;
	});
}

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

/** True when the words hold exactly this amount, in digits or spelled out. */
export function statesAmount(
	excerpt: string,
	amount_minor: number,
	currency: string,
): boolean {
	const text = normalizeSpokenText(excerpt);
	if (otherCurrency(text, currency)) return false;
	const marked = extractMoneyAndPercentClaims(excerpt).flatMap((claim) =>
		claim.kind === "money" ? [claim.amount_cents] : [],
	);
	/* A marked amount decides: a bare number beside it is a size or a count. */
	if (marked.length > 0) return marked.includes(amount_minor);
	for (const match of text.matchAll(
		/(?<![\d.,])(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?(k)?(?![\d%]|\s*percent)/gi,
	)) {
		const digits = `${(match[1] ?? "").replaceAll(",", "")}${(match[2] ?? "").padEnd(2, "0")}`;
		const factor = match[3] === undefined ? 1n : 1000n;
		if (BigInt(digits) * factor === BigInt(amount_minor)) return true;
	}
	return findSpelledNumbers(text).some((n) => n.value * 100 === amount_minor);
}

/** True when the words hold exactly this percentage (a percent word or sign is needed). */
export function statesPercent(excerpt: string, bps: number): boolean {
	return extractMoneyAndPercentClaims(excerpt).some(
		(claim) => claim.kind === "percent" && claim.bps === bps,
	);
}

const NOT = String.raw`\b(?:not|no|never|isn'?t|aren'?t|wasn'?t)\s+(?:a\s+|any\s+)?`;
const NO_TAX =
	/\b(?:no|without|don'?t (?:charge|add)(?: any)?|do not (?:charge|add)(?: any)?|zero) (?:sales )?tax\b|\bnot taxable\b|\bnon-?taxable\b|\bzero[- ]rated\b|\b(?:tax[- ]?)?exempt\b|\btax[- ]free\b/g;
const TAX =
	/\b(?:plus|with|add|charge|and) (?:the )?(?:sales )?tax\b|\btaxable\b|\bnormal tax\b|\bstandard tax\b/;
const NOT_EXEMPT = new RegExp(`${NOT}(?:tax[- ]?)?(?:exempt|free)\\b`);

/** The words name this tax class plainly. Words that say both, or deny one, name neither. */
export function statesTaxClass(
	excerpt: string,
	tax_class: "standard" | "exempt",
): boolean {
	const text = flat(excerpt).replace(/[\u2018\u2019]/g, "'");
	const rest = text.replace(NO_TAX, " ");
	const exempt = rest !== text && !NOT_EXEMPT.test(text);
	const taxed = NOT_EXEMPT.test(text) || TAX.test(rest);
	return exempt !== taxed && (tax_class === "exempt" ? exempt : taxed);
}
