import { chunkSizes, digitWords, splitBySizes } from "./number_words.js";
import { digitGroups, digitStyle } from "./numbers.js";
import {
	endsClean,
	type Found,
	grouped,
	isAsciiDigit,
	isWordChar,
	pause,
	type Renderer,
	type ScanContext,
	startsClean,
	words,
} from "./scan_support.js";
import type { Piece } from "./types.js";

/**
 * Phone numbers: digit by digit, in groups, with an abstract pause between groups. The
 * grouping of a national number comes from options by its length; a length with no entry
 * keeps the groups as written. A country code is said as "plus" and its digits.
 *
 * The grouping is never applied to 13 or more digits: the scanner leaves such a run as
 * written (see render.ts), so a card-like number is never made easier to say.
 */

const NATIONAL: readonly RegExp[] = [
	/^(1)[ -]?\((\d{3})\) ?(\d{3})[-. ](\d{4})(?!\d)/,
	/^(1)([-. ])(\d{3})\2(\d{3})\2(\d{4})(?!\d)/,
	/^\((\d{3})\) ?(\d{3})[-. ](\d{4})(?!\d)/,
	/^(\d{3})([-. ])(\d{3})\2(\d{4})(?!\d)/,
	/^(0\d{1,4})([ -])(\d{3,4})\2(\d{3,4})(?!\d)/,
];
/** Seven digits are taken as a phone number only with a hyphen ("555-0142"). */
const LOCAL = /^(\d{3})-(\d{4})(?!\d)/;
/** ...and not when a unit or a percent sign follows: "200-3000 sq ft" is a range. */
const NOT_A_PHONE_AFTER =
	/^ ?(?:%|percent|sq|cu|ft|feet|foot|yds?|lbs?|inch|mm|cm|kg|gal|hrs?|mins?|days?|weeks?|dollars?|units?|pieces?)(?![\p{L}])/iu;
const EXTENSION = /^,? ?(?:extension|ext\.?|x) ?(\d{1,6})(?![\p{L}\p{N}])/iu;
const SPACED = /^\d(?: \d){1,11}(?:, \d(?: \d){0,11}){0,5}/;

/** Digit groups written after a "+": single separators, brackets allowed around a group. */
function readGroups(
	window: string,
	from: number,
): { groups: string[]; end: number } {
	const groups: string[] = [];
	let index = from;
	while (index < window.length && groups.length < 8) {
		let cursor = index;
		if (groups.length > 0 && " .-".includes(window[cursor] ?? "\n")) cursor++;
		const bracketed = window[cursor] === "(";
		if (bracketed) cursor++;
		let stop = cursor;
		while (isAsciiDigit(window[stop])) stop++;
		if (stop === cursor) break;
		if (bracketed && window[stop] !== ")") break;
		groups.push(window.slice(cursor, stop));
		index = bracketed ? stop + 1 : stop;
	}
	return { groups, end: index };
}

/** The national number's groups: from options for its length, else as written, else threes. */
function nationalGroups(
	ctx: ScanContext,
	written: readonly string[],
): string[] {
	const digits = written.join("");
	const sizes =
		ctx.options.phoneGrouping[String(digits.length)] ??
		(written.length > 1
			? written.map((group) => group.length)
			: chunkSizes(digits.length));
	return splitBySizes(digits, sizes);
}

function withExtension(ctx: ScanContext, end: number, pieces: Piece[]): Found {
	const extension = EXTENSION.exec(ctx.text.slice(end, end + 24));
	if (extension === null || !endsClean(ctx.text, end + extension[0].length))
		return { kind: "phone", end, pieces };
	return {
		kind: "phone",
		end: end + extension[0].length,
		pieces: [
			...pieces,
			pause("long"),
			words(`extension ${digitWords(extension[1] ?? "", digitStyle(ctx))}`),
		],
	};
}

/** "+1 876 555 0142", "+18765550142", "+44 20 7946 0958". */
export const internationalPhoneAt: Renderer = (ctx, at, window) => {
	if (window[0] !== "+" || isWordChar(ctx.text[at - 1])) return undefined;
	const { groups, end: windowEnd } = readGroups(window, 1);
	const total = groups.join("").length;
	if (total < 8 || total > 15) return undefined;
	const end = at + windowEnd;
	if (!endsClean(ctx.text, end)) return undefined;
	const [first = "", ...rest] = groups;
	let code: string | undefined;
	let national: string[];
	if (rest.length === 0) {
		// No written grouping. Only +1 has a known length; any other is said in threes.
		const isNanp = first.length === 11 && first.startsWith("1");
		code = isNanp ? "1" : undefined;
		national = isNanp
			? nationalGroups(ctx, [first.slice(1)])
			: splitBySizes(first, chunkSizes(first.length));
	} else if (first.length <= 3) {
		code = first;
		national = nationalGroups(ctx, rest);
	} else {
		national = groups;
	}
	const spokenGroups = grouped(digitGroups(ctx, national));
	if (code === undefined) {
		const [lead, ...others] = spokenGroups;
		const leadText = lead?.kind === "words" ? lead.text : "";
		return withExtension(ctx, end, [words(`plus ${leadText}`), ...others]);
	}
	if (ctx.options.omitCountryCodes.includes(code))
		return withExtension(ctx, end, spokenGroups);
	return withExtension(ctx, end, [
		words(`plus ${digitWords(code, digitStyle(ctx))}`),
		pause("long"),
		...spokenGroups,
	]);
};

/** "876-555-0142", "(876) 555-0142", "1-876-555-0142", "020 7946 0958", "555-0142". */
export const nationalPhoneAt: Renderer = (ctx, at, window) => {
	const first = window[0];
	if (first !== "(" && !startsClean(ctx.text, at)) return undefined;
	if (first === "(" && isWordChar(ctx.text[at - 1])) return undefined;
	let match: RegExpExecArray | null = null;
	for (const pattern of NATIONAL) {
		match = pattern.exec(window);
		if (match !== null) break;
	}
	if (match === null) {
		match = LOCAL.exec(window);
		if (match === null) return undefined;
		const before = ctx.text[at - 1];
		if (before !== undefined && "$€£¥₹#".includes(before)) return undefined;
		if (NOT_A_PHONE_AFTER.test(window.slice(match[0].length))) return undefined;
	}
	const end = at + match[0].length;
	if (!endsClean(ctx.text, end)) return undefined;
	const written = match
		.slice(1)
		.filter(
			(part): part is string => part !== undefined && isAsciiDigit(part[0]),
		);
	return withExtension(
		ctx,
		end,
		grouped(digitGroups(ctx, nationalGroups(ctx, written))),
	);
};

/**
 * "8 7 6, 5 5 5, 0 1 4 2": digits already spaced out for a read-back by the server's own
 * helpers. The written groups are kept; the whole string is one token, heard whole or not.
 */
export const spacedDigitsAt: Renderer = (ctx, at, window) => {
	if (!startsClean(ctx.text, at)) return undefined;
	const match = SPACED.exec(window);
	if (match === null) return undefined;
	const end = at + match[0].length;
	if (!endsClean(ctx.text, end)) return undefined;
	const groups = match[0].split(", ").map((group) => group.replaceAll(" ", ""));
	return { kind: "digits", end, pieces: grouped(digitGroups(ctx, groups)) };
};
