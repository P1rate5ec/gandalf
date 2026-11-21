import { phoneWordBefore } from "./evidence.js";
import { chunkSizes, digitWords, splitBySizes } from "./number_words.js";
import { digitGroups, digitStyle, rangeEvidenceAfter } from "./numbers.js";
import { DEFAULT_PHONE_GROUPING } from "./options.js";
import {
	endsClean,
	type Found,
	grouped,
	isAsciiDigit,
	isWordChar,
	own,
	pause,
	type Renderer,
	type ScanContext,
	startsClean,
	untouched,
	words,
} from "./scan_support.js";
import type { Piece } from "./types.js";

/**
 * Phone numbers: digit by digit, in groups, with an abstract pause between groups. A North
 * American number, and any number written without groups, takes the grouping options give
 * for its length; another number keeps the groups it is written in unless options set a
 * grouping for its length. A country code is said as "plus" and its digits.
 *
 * Seven digits written "555-0142" are a phone number only on positive evidence: a word such
 * as call, phone, number, tel, text or fax before it in the clause (SPR-2). Before a unit, a
 * currency code or a plural noun they are a range (numbers.ts); otherwise they are left as
 * written with a note.
 *
 * The grouping is never applied to 13 or more digits: the scanner leaves such a run as
 * written (see render.ts), so a card-like number is never made easier to say.
 */

/** North American shapes (an area code, three, four), then a number with a trunk zero. */
const NANP: readonly RegExp[] = [
	/^(1)[ -]?\((\d{3})\) ?(\d{3})[-. ](\d{4})(?!\d)/,
	/^(1)([-. ])(\d{3})\2(\d{3})\2(\d{4})(?!\d)/,
	/^\((\d{3})\) ?(\d{3})[-. ](\d{4})(?!\d)/,
	/^(\d{3})([-. ])(\d{3})\2(\d{4})(?!\d)/,
	/^(\d{3}) (\d{3})-(\d{4})(?!\d)/,
];
const TRUNK = /^(0\d{1,4})([ -])(\d{3,4})\2(\d{3,4})(?!\d)/;
/** Seven digits are a phone number only with a hyphen ("555-0142"), and only on evidence. */
const LOCAL = /^(\d{3})-(\d{4})(?!\d)/;
/** SPR-10: "555 0199", seven digits split by a space. */
const LOCAL_SPACED = /^(\d{3}) (\d{4})(?!\d|[.,]\d)/;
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

const sameSizes = (
	a: readonly number[] | undefined,
	b: readonly number[] | undefined,
) =>
	a !== undefined &&
	b !== undefined &&
	a.length === b.length &&
	a.every((size, index) => size === b[index]);

/**
 * The national number's groups: from options for its length, else as written, else threes.
 * A number that is not North American and is written in groups keeps them, unless options
 * set their own grouping for its length ("0171 555 0199" is not 1-3-3-4).
 */
function nationalGroups(
	ctx: ScanContext,
	written: readonly string[],
	northAmerican: boolean,
): string[] {
	const digits = written.join("");
	const length = String(digits.length);
	const configured = own(ctx.options.phoneGrouping, length);
	const keepWritten =
		written.length > 1 &&
		(configured === undefined ||
			(!northAmerican &&
				sameSizes(configured, own(DEFAULT_PHONE_GROUPING, length))));
	const sizes = keepWritten
		? written.map((group) => group.length)
		: (configured ?? chunkSizes(digits.length));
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
			? nationalGroups(ctx, [first.slice(1)], true)
			: splitBySizes(first, chunkSizes(first.length));
	} else if (first.length <= 3) {
		code = first;
		national = nationalGroups(ctx, rest, code === "1");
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
	let northAmerican = true;
	for (const pattern of NANP) {
		match = pattern.exec(window);
		if (match !== null) break;
	}
	if (match === null) {
		match = TRUNK.exec(window);
		northAmerican = false;
	}
	if (match === null) {
		if (first === "(") return undefined;
		return localAt(ctx, at, window);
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
		grouped(digitGroups(ctx, nationalGroups(ctx, written, northAmerican))),
	);
};

/** SPR-2: "555-0142" is a phone number after a call word; "500-1000 blocks" is a range. */
function localAt(
	ctx: ScanContext,
	at: number,
	window: string,
): Found | undefined {
	const match = LOCAL.exec(window);
	if (match === null) return localSpacedAt(ctx, at, window);
	const before = ctx.text[at - 1];
	if (before !== undefined && "$€£¥₹#".includes(before)) return undefined;
	const end = at + match[0].length;
	if (!endsClean(ctx.text, end)) return undefined;
	const [, low = "", high = ""] = match;
	const phone = phoneWordBefore(ctx, at);
	const range =
		!high.startsWith("0") &&
		Number(low) < Number(high) &&
		rangeEvidenceAfter(ctx, end);
	if (range && !phone) return undefined; // numberRangeAt says it.
	if (!phone || range)
		return untouched(
			ctx,
			at,
			end,
			"left_alone",
			range
				? "seven digits that may be a phone number or a range"
				: "seven digits with no sign of a phone number",
		);
	return withExtension(
		ctx,
		end,
		grouped(digitGroups(ctx, nationalGroups(ctx, [low, high], true))),
	);
}

/**
 * "555 0199": a phone number after a call word. Without one it is left as written when the
 * second group starts with 0 (it would otherwise be half a quantity, half a digit string);
 * other pairs ("120 1500") stay two numbers.
 */
function localSpacedAt(
	ctx: ScanContext,
	at: number,
	window: string,
): Found | undefined {
	const match = LOCAL_SPACED.exec(window);
	if (match === null) return undefined;
	const before = ctx.text[at - 1];
	if (before !== undefined && "$€£¥₹#".includes(before)) return undefined;
	const end = at + match[0].length;
	if (!endsClean(ctx.text, end)) return undefined;
	const [, low = "", high = ""] = match;
	if (phoneWordBefore(ctx, at))
		return withExtension(
			ctx,
			end,
			grouped(digitGroups(ctx, nationalGroups(ctx, [low, high], true))),
		);
	if (!high.startsWith("0")) return undefined;
	return untouched(
		ctx,
		at,
		end,
		"left_alone",
		"seven digits with no sign of a phone number",
	);
}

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
