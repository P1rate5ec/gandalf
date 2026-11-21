import { yearWords } from "./number_words.js";
import {
	type Found,
	isLastInText,
	isWordChar,
	keepsFullStop,
	own,
	type Renderer,
	type ScanContext,
	said,
	untouched,
} from "./scan_support.js";

/**
 * A small explicit table of abbreviations and symbols. An entry is expanded only where its
 * position leaves one reading; otherwise it is left as written and, when it is a known
 * two-way case ("St." is Street or Saint), a note is raised.
 */

/** Expanded wherever they stand as a whole word, in small letters or with a first capital. */
const COMMON: Readonly<Record<string, string>> = {
	approx: "approximately",
	appt: "appointment",
	appts: "appointments",
	qty: "quantity",
};
/** Road words with one reading, expanded wherever they stand, written exactly so. */
const ROADS: Readonly<Record<string, string>> = {
	Blvd: "Boulevard",
	Hwy: "Highway",
	Pkwy: "Parkway",
};
/** Expanded only before a number or a unit letter: "Apt 4B", "Ste 200". */
const BEFORE_NUMBER: Readonly<Record<string, string>> = {
	Apt: "Apartment",
	Ste: "Suite",
};
/** Street words: expanded only after a house number and a street name ("12 Main St"). */
const STREET: Readonly<Record<string, string>> = {
	St: "Street",
	Rd: "Road",
	Ave: "Avenue",
	Dr: "Drive",
	Ln: "Lane",
	Ct: "Court",
};
/** The other reading of the same letters, taken only before a name and not after one. */
const TITLE: Readonly<Record<string, string>> = { St: "Saint", Dr: "Doctor" };

const WORD = /^([A-Za-z]{2,6})(\.)?(?![\p{L}\p{N}])/u;
/** A house number (also spaced out digit by digit), an optional compass letter, one to three name words. */
const AFTER_HOUSE_AND_NAME =
	/(?:^|[\s,(])(?:\d{1,6}[A-Za-z]?|\d(?: \d){1,7})(?: [NSEW]\.?)?(?: (?:\p{Lu}[\p{L}'’-]{0,24}\.?|\d{1,3}(?:st|nd|rd|th))){1,3} $/u;
const AFTER_NAME = /\p{Lu}[\p{L}'’-]* $/u;
const BEFORE_NAME = /^\.? \p{Lu}\p{L}/u;
const ESTABLISHED = /^est\. (\d{4})(?![\p{L}\p{N}])/iu;
const WITH = /^w\/(o(?![\p{L}\p{N}]))?/iu;
const AND_OR = /^and\/or(?![\p{L}\p{N}])/iu;
/**
 * SPR-13: a word inside an email address the server has already spelled out ("info at qty
 * dot com") is a label, never an abbreviation: before " dot " or " at <label> dot ", or after
 * "dot ".
 */
const SPELLED_ADDRESS_AFTER = /^\.? (?:dot|at \S{1,64} dot) /;
const SPELLED_ADDRESS_BEFORE = /(?:^|\s)dot $/;

function expanded(
	ctx: ScanContext,
	end: number,
	hadFullStop: boolean,
	word: string,
	dropFullStop = false,
): Found {
	const keep =
		hadFullStop &&
		(dropFullStop ? isLastInText(ctx.text, end) : keepsFullStop(ctx.text, end));
	return said("abbreviation", end, keep ? `${word}.` : word);
}

/** Abbreviations that start with a letter. */
export const abbreviationAt: Renderer = (ctx, at, window) => {
	const established = ESTABLISHED.exec(window);
	if (established !== null) {
		const year = Number(established[1]);
		if (year >= 1000 && year <= 2999)
			return said(
				"abbreviation",
				at + established[0].length,
				`established ${yearWords(year)}`,
			);
	}
	const withMatch = WITH.exec(window);
	if (withMatch !== null) {
		const end = at + withMatch[0].length;
		const word = withMatch[1] === undefined ? "with" : "without";
		// "w/tax": the next word is glued on, so a space is said between them.
		return said(
			"abbreviation",
			end,
			isWordChar(ctx.text[end]) ? `${word} ` : word,
		);
	}
	const andOr = AND_OR.exec(window);
	if (andOr !== null)
		return said("abbreviation", at + andOr[0].length, "and or");

	const match = WORD.exec(window);
	if (match === null) return undefined;
	const [whole, written = "", fullStop] = match;
	if (
		SPELLED_ADDRESS_AFTER.test(
			window.slice(written.length, written.length + 72),
		) ||
		SPELLED_ADDRESS_BEFORE.test(ctx.text.slice(Math.max(0, at - 5), at))
	)
		return undefined;
	const end = at + whole.length;
	const hadFullStop = fullStop !== undefined;
	const common = own(COMMON, written.toLowerCase());
	if (common !== undefined && /^[A-Za-z][a-z]+$/.test(written)) {
		const capital = /^[A-Z]/.test(written);
		return expanded(
			ctx,
			end,
			hadFullStop,
			capital ? common.charAt(0).toUpperCase() + common.slice(1) : common,
			true,
		);
	}
	const road = own(ROADS, written);
	if (road !== undefined) return expanded(ctx, end, hadFullStop, road);
	const beforeNumber = own(BEFORE_NUMBER, written);
	if (beforeNumber !== undefined) {
		return /^\.? #?\d/.test(window.slice(written.length))
			? expanded(ctx, end, hadFullStop, beforeNumber, true)
			: undefined;
	}
	const street = own(STREET, written);
	if (street === undefined) {
		if (written.toLowerCase() === "est" && hadFullStop)
			return untouched(
				ctx,
				at,
				end,
				"ambiguous_abbreviation",
				'"est." may be estimate, estimated or established',
			);
		return undefined;
	}
	const before = ctx.text.slice(Math.max(0, at - 72), at);
	if (AFTER_HOUSE_AND_NAME.test(before))
		return expanded(ctx, end, hadFullStop, street);
	const title = own(TITLE, written);
	if (
		title !== undefined &&
		BEFORE_NAME.test(window.slice(written.length)) &&
		!AFTER_NAME.test(before)
	)
		return expanded(ctx, end, hadFullStop, title, true);
	return untouched(
		ctx,
		at,
		end,
		"ambiguous_abbreviation",
		`"${written}" is not after a house number and street name${title === undefined ? "" : ", nor clearly a title before a name"}`,
	);
};

/** "&" is "and"; "@" between spaces is "at". Spaces are added where the symbol was glued on. */
export const symbolAt: Renderer = (ctx, at, window) => {
	const symbol = window[0];
	const before = ctx.text[at - 1];
	const after = ctx.text[at + 1];
	if (symbol === "&") {
		if (!isWordChar(before) && before !== " ") return undefined;
		if (!isWordChar(after) && after !== " ") return undefined;
		return said(
			"symbol",
			at + 1,
			`${before === " " ? "" : " "}and${after === " " ? "" : " "}`,
		);
	}
	if (symbol === "@" && before === " " && after === " ")
		return said("symbol", at + 1, "at");
	return undefined;
};
