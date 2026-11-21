import { cardinalWords, digitWords } from "./number_words.js";
import {
	article,
	endsClean,
	type Found,
	isWordChar,
	keepsFullStop,
	own,
	type Renderer,
	type ScanContext,
	said,
	startsClean,
} from "./scan_support.js";

/**
 * Measurements common on a building site, only where the written form is unambiguous:
 * a number with a unit ("12 ft", "50 sq ft"), lumber and sheet sizes ("2x4", "4x8"),
 * a fraction with a unit ("3/4 inch"), and feet with inches ("10'6\"").
 *
 * Left alone on purpose: a lone `6"` or `10'` with a straight quote (it may close a
 * quotation), a bare "in" (it is also a word; it is read as inches only right after a feet
 * measure: "12 ft 6 in"), "m" (metres, minutes or million), a fraction with no unit ("3/4"
 * may be a date), and sizes with marks on each side ("4'x8'").
 */

interface Unit {
	readonly one: string;
	readonly other: string;
}
const unit = (one: string, other = `${one}s`): Unit => ({ one, other });
const FOOT = unit("foot", "feet");
const INCH = unit("inch", "inches");

/** Keyed by the written unit, lower case, with dots and spaces removed. */
const UNITS: Readonly<Record<string, Unit>> = {
	ft: FOOT,
	sqft: unit("square foot", "square feet"),
	cuft: unit("cubic foot", "cubic feet"),
	yd: unit("yard"),
	yds: unit("yard"),
	sqyd: unit("square yard"),
	sqyds: unit("square yard"),
	cuyd: unit("cubic yard"),
	cuyds: unit("cubic yard"),
	lb: unit("pound"),
	lbs: unit("pound"),
	oz: unit("ounce"),
	gal: unit("gallon"),
	mm: unit("millimeter"),
	cm: unit("centimeter"),
	km: unit("kilometer"),
	kg: unit("kilogram"),
	hr: unit("hour"),
	hrs: unit("hour"),
	min: unit("minute"),
	mins: unit("minute"),
	inch: INCH,
	inches: INCH,
};
const UNIT = String.raw`(sq\.? ?ft|cu\.? ?ft|sq\.? ?yds?|cu\.? ?yds?|sqft|ft|yds?|lbs?|oz|gal|mm|cm|km|kg|hrs?|mins?)(\.)?`;
const QUANTITY = String.raw`(\d{1,3}(?:,\d{3}){1,2}|\d{1,6})(?:\.(\d{1,3}))?`;
const WITH_UNIT = new RegExp(
	`^${QUANTITY}( ?|-)${UNIT}(?![\\p{L}\\p{N}])`,
	"iu",
);
const SIZE =
	/^(\d{1,4})( ?[x×] ?)(\d{1,4})(?:\2(\d{1,4}))?(s)?(?![\p{L}\p{N}])/iu;
const UNIT_AFTER_SIZE = new RegExp(`^ ${UNIT}(?![\\p{L}\\p{N}])`, "iu");
const FRACTION =
	/^(?:(\d{1,3}) )?(\d{1,2})\/(\d{1,2})(?:[ -]?(inch(?:es)?|ft|yds?)(?![\p{L}\p{N}])|(″))/iu;
const FEET_INCHES =
	/^(\d{1,3})(['′]) ?(\d{1,2})(?: (\d{1,2})\/(\d{1,2}))?(["″])/;
const PRIME_ONLY = /^(\d{1,3})([′″])/;
/** "6 in." after "12 ft": inches, because a feet measure stands just before. */
const INCHES_AFTER_FEET = /^(\d{1,2}) ?in(\.)?(?![\p{L}\p{N}])/u;
const FEET_JUST_BEFORE = /(?:ft|feet|foot)\.? $/i;

const DENOMINATORS: Readonly<Record<string, Unit>> = {
	"2": unit("half", "halves"),
	"3": unit("third"),
	"4": unit("quarter"),
	"8": unit("eighth"),
	"16": unit("sixteenth"),
	"32": unit("thirty-second"),
	"64": unit("sixty-fourth"),
};

const unitKey = (written: string) => written.toLowerCase().replace(/[. ]/g, "");

/** "three quarters", "one half"; undefined unless a proper fraction of a building denominator. */
function fractionWords(top: string, bottom: string): string | undefined {
	const name = own(DENOMINATORS, bottom);
	const count = Number(top);
	if (name === undefined || top.startsWith("0")) return undefined;
	if (count < 1 || count >= Number(bottom)) return undefined;
	return `${cardinalWords(count)} ${count === 1 ? name.one : name.other}`;
}

/** The unit's own full stop, kept only when it also ends the sentence. */
function withFullStop(
	ctx: ScanContext,
	end: number,
	hadFullStop: boolean,
	found: Found,
	spoken: string,
): Found {
	return hadFullStop && keepsFullStop(ctx.text, end)
		? { ...found, pieces: [{ kind: "words", text: `${spoken}.` }] }
		: found;
}

/**
 * A unit written after a space at `at` (the rest of the window is given): its plural name,
 * with its own full stop when that also ends the sentence, and where it ends.
 */
export function unitAfter(
	ctx: ScanContext,
	at: number,
	rest: string,
): { words: string; end: number } | undefined {
	const match = UNIT_AFTER_SIZE.exec(rest);
	const name = match === null ? undefined : own(UNITS, unitKey(match[1] ?? ""));
	if (match === null || name === undefined) return undefined;
	const end = at + match[0].length;
	if (match[2] === undefined)
		return endsClean(ctx.text, end) ? { words: name.other, end } : undefined;
	return {
		words: keepsFullStop(ctx.text, end) ? `${name.other}.` : name.other,
		end,
	};
}

/** "12 ft 6 in", "12 ft. 6 in.": the inches of a feet measure. */
function inchesAfterFeet(
	ctx: ScanContext,
	at: number,
	window: string,
): Found | undefined {
	if (ctx.lastKind !== "measurement" || ctx.lastEnd !== at - 1)
		return undefined;
	if (!FEET_JUST_BEFORE.test(ctx.text.slice(Math.max(0, at - 7), at)))
		return undefined;
	const match = INCHES_AFTER_FEET.exec(window);
	if (match === null) return undefined;
	const end = at + match[0].length;
	if (match[2] === undefined && !endsClean(ctx.text, end)) return undefined;
	const count = Number(match[1]);
	const spoken = `${cardinalWords(count)} ${count === 1 ? INCH.one : INCH.other}`;
	return withFullStop(
		ctx,
		end,
		match[2] !== undefined,
		said("measurement", end, spoken),
		spoken,
	);
}

/** "12 ft", "1,200 sq. ft.", "2.5 gal", "12-ft" (said "twelve foot"). */
export const quantityWithUnitAt: Renderer = (ctx, at, window) => {
	if (!startsClean(ctx.text, at)) return undefined;
	const match = WITH_UNIT.exec(window);
	if (match === null) return inchesAfterFeet(ctx, at, window);
	const [, wholeRaw = "", decimals, joiner, written = "", fullStop] = match;
	const whole = wholeRaw.replaceAll(",", "");
	if (whole.length > 1 && whole.startsWith("0")) return undefined;
	const name = own(UNITS, unitKey(written));
	if (name === undefined) return undefined;
	const end = at + match[0].length;
	if (fullStop === undefined && !endsClean(ctx.text, end)) return undefined;
	const value = Number(whole);
	// "a 12-ft ladder": a hyphenated measure describes a thing and stays singular.
	const singular = joiner === "-" || (value === 1 && decimals === undefined);
	let spoken = cardinalWords(value, ctx.options.hundredsAnd);
	if (decimals !== undefined) spoken += ` point ${digitWords(decimals)}`;
	spoken += ` ${singular ? name.one : name.other}`;
	return withFullStop(
		ctx,
		end,
		fullStop !== undefined,
		said("measurement", end, spoken),
		spoken,
	);
};

/** SPR-16: "two by six" made plural is "two by sixes"; "twenty" is "twenties". */
function pluralOfNumber(spoken: string): string {
	if (spoken.endsWith("x")) return `${spoken}es`;
	if (spoken.endsWith("y")) return `${spoken.slice(0, -1)}ies`;
	return `${spoken}s`;
}

/** "2x4", "2 x 4", "2×4×8", "2x4s", "10x12 ft". */
export const sizeAt: Renderer = (ctx, at, window) => {
	if (!startsClean(ctx.text, at)) return undefined;
	const match = SIZE.exec(window);
	if (match === null) return undefined;
	const numbers = [match[1], match[3], match[4]].filter(
		(part): part is string => part !== undefined,
	);
	if (numbers.some((part) => part.length > 1 && part.startsWith("0")))
		return undefined;
	let end = at + match[0].length;
	if (!endsClean(ctx.text, end)) return undefined;
	const next = ctx.text[end];
	if (next === "'" || next === '"') return undefined;
	let spoken = numbers.map((part) => cardinalWords(Number(part))).join(" by ");
	if (match[5] !== undefined) spoken = pluralOfNumber(spoken);
	const after = UNIT_AFTER_SIZE.exec(window.slice(match[0].length));
	const name = after === null ? undefined : own(UNITS, unitKey(after[1] ?? ""));
	if (after !== null && name !== undefined && match[5] === undefined) {
		const unitEnd = end + after[0].length;
		if (after[2] !== undefined || endsClean(ctx.text, unitEnd)) {
			end = unitEnd;
			spoken += ` ${name.other}`;
			return withFullStop(
				ctx,
				end,
				after[2] !== undefined,
				said("measurement", end, spoken),
				spoken,
			);
		}
	}
	return said("measurement", end, spoken);
};

/** "3/4 inch" is "three quarters of an inch"; "1 1/2 inches" is "one and one half inches". */
export const fractionWithUnitAt: Renderer = (ctx, at, window) => {
	if (!startsClean(ctx.text, at)) return undefined;
	const match = FRACTION.exec(window);
	if (match === null) return undefined;
	const [, whole, top = "", bottom = "", written, doublePrime] = match;
	const fraction = fractionWords(top, bottom);
	if (fraction === undefined) return undefined;
	if (whole !== undefined && whole.length > 1 && whole.startsWith("0"))
		return undefined;
	const name =
		doublePrime === undefined ? own(UNITS, unitKey(written ?? "")) : INCH;
	if (name === undefined) return undefined;
	const end = at + match[0].length;
	if (isWordChar(ctx.text[end])) return undefined;
	const spoken =
		whole === undefined
			? `${fraction} of ${article(name.one)} ${name.one}`
			: `${cardinalWords(Number(whole))} and ${fraction} ${name.other}`;
	return said("measurement", end, spoken);
};

/** `10'6"` is "ten feet six inches"; the typographic marks alone (10′, 6″) are also read. */
export const feetInchesAt: Renderer = (ctx, at, window) => {
	if (!startsClean(ctx.text, at)) return undefined;
	const both = FEET_INCHES.exec(window);
	if (both !== null) {
		const [, feet = "", , inches = "", top, bottom] = both;
		const end = at + both[0].length;
		if (isWordChar(ctx.text[end])) return undefined;
		const feetCount = Number(feet);
		const inchCount = Number(inches);
		let inchWords = cardinalWords(inchCount);
		let inchName = inchCount === 1 ? INCH.one : INCH.other;
		if (top !== undefined && bottom !== undefined) {
			const fraction = fractionWords(top, bottom);
			if (fraction === undefined) return undefined;
			inchWords += ` and ${fraction}`;
			inchName = INCH.other;
		}
		return said(
			"measurement",
			end,
			`${cardinalWords(feetCount)} ${feetCount === 1 ? FOOT.one : FOOT.other} ${inchWords} ${inchName}`,
		);
	}
	const prime = PRIME_ONLY.exec(window);
	if (prime === null) return undefined;
	const end = at + prime[0].length;
	if (isWordChar(ctx.text[end])) return undefined;
	const count = Number(prime[1]);
	const name = prime[2] === "′" ? FOOT : INCH;
	return said(
		"measurement",
		end,
		`${cardinalWords(count)} ${count === 1 ? name.one : name.other}`,
	);
};
