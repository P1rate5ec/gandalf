/*
 * What was asked for, in one comparable form, and whether the configured words cover it. Pure.
 * A match is any shared word: it errs to "covered", so a question is listed only when no word of
 * it is in the owner's own text.
 */

const SMALL: ReadonlySet<string> = new Set(
	"a an and any are as at be can do for from have i in is it job like me my near need new of on or our please repair replace replacement some that the their them there this to want we with work would you your street st road rd avenue ave drive dr lane ln unit suite apt".split(
		" ",
	),
);

const words = (text: string): string[] =>
	text
		.normalize("NFKC")
		.toLowerCase()
		.split(/[^\p{L}]+/u)
		.filter((word) => word.length > 2 && !SMALL.has(word));

/** Plural, -ing, -ed and -er forms of one word share a stem: deck and decks, roof and roofing. */
const stem = (word: string): string =>
	word.replace(/(?<=.{3})(?:ings?|ers?|ed|es|s|e)$/, "").slice(0, 5);

const shares = (text: string, label: string): boolean => {
	const configured = new Set(words(text).map(stem));
	return words(label).some((word) => configured.has(stem(word)));
};

export interface Asked {
	readonly key: string;
	readonly label: string;
}

/** A kind of work or a product, with numbers and small words out; undefined when none is left. */
export function workOf(text: string): Asked | undefined {
	const kept = words(text.slice(0, 300)).slice(0, 6);
	if (kept.length === 0) return undefined;
	return {
		key: [...new Set(kept.map(stem))].sort().join(" "),
		label: kept.join(" "),
	};
}

/** The town of a place, never its street or number; undefined when none can be told. */
export function placeOf(text: string): Asked | undefined {
	const parts = text
		.slice(0, 300)
		.split(",")
		.map((part) => part.trim());
	const last = parts.filter((part) => part !== "" && !/\d/.test(part)).at(-1);
	const source =
		last ?? (/\d/.test(text) ? words(text).slice(-1).join(" ") : text);
	const kept = words(source).slice(-3);
	if (kept.length === 0) return undefined;
	return { key: kept.join(" "), label: kept.join(" ") };
}

export const servesWork = shares;
export const servesPlace = shares;
