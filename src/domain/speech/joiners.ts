import { weekdayEndsAt, weekdayStartsAt } from "./dates.js";
import { moneyAt } from "./money.js";
import { numberAt } from "./numbers.js";
import {
	type Found,
	own,
	type ScanContext,
	said,
	WINDOW,
} from "./scan_support.js";
import { timeAt } from "./times.js";

/**
 * Marks that join two rendered tokens: a dash between two amounts, times, numbers or
 * weekdays is "to" ("$200–$300", "Mon-Fri"), and a slash after an amount or number before a
 * unit is "per" ("$45/hr"). They are tried only right after such a token, and a dash is
 * "to" only when the same kind of token follows it.
 */

const DASH = /^( ?)([–—-])( ?)/;
const PER =
	/^\/(sq\.? ?ft|sqft|hour|hr|day|week|wk|month|mo|year|yr|ft|foot|yd|yard|lb|gal|unit|person|visit|load|job|each|ea)(?![\p{L}\p{N}])/iu;
const PER_WORDS: Readonly<Record<string, string>> = {
	sqft: "square foot",
	hr: "hour",
	wk: "week",
	mo: "month",
	yr: "year",
	ft: "foot",
	yd: "yard",
	lb: "pound",
	gal: "gallon",
	ea: "each",
};

/** Tried at the position where the previous token ended. */
export function joinerAt(
	ctx: ScanContext,
	at: number,
	window: string,
): Found | undefined {
	const first = window[0];
	if (first === "/") {
		if (ctx.lastEnd !== at) return undefined;
		if (
			ctx.lastKind !== "money" &&
			ctx.lastKind !== "number" &&
			ctx.lastKind !== "measurement"
		)
			return undefined;
		const per = PER.exec(window);
		if (per === null) return undefined;
		const key = (per[1] ?? "").toLowerCase().replace(/[. ]/g, "");
		const word = own(PER_WORDS, key) ?? key;
		return said(
			"symbol",
			at + per[0].length,
			word === "each" ? " each" : ` per ${word}`,
		);
	}
	const dash = DASH.exec(window);
	if (dash === null || ctx.lastEnd !== at) return undefined;
	const [whole, spaceBefore, mark, spaceAfter] = dash;
	// "$200 -$300" is an amount and a negative amount, not a range.
	if (spaceBefore !== spaceAfter) return undefined;
	const next = at + whole.length;
	const rest = ctx.text.slice(next, next + WINDOW);
	const hyphen = mark === "-";
	let joins = false;
	if (ctx.lastKind === "money")
		joins = moneyAt(ctx, next, rest)?.kind === "money";
	else if (ctx.lastKind === "time")
		joins = timeAt(ctx, next, rest)?.kind === "time";
	else if (ctx.lastKind === "number" && !hyphen)
		joins = numberAt(ctx, next, rest)?.kind === "number";
	else if (ctx.lastKind === "date" || ctx.lastKind === "text")
		joins = weekdayEndsAt(ctx, at) && weekdayStartsAt(rest);
	return joins ? said("symbol", next, " to ") : undefined;
}
