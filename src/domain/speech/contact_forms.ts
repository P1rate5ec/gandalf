import { SPELLED_DOMAIN_SUBSTRINGS } from "../contact/email.js";
import { digitWords } from "./number_words.js";
import { digitStyle } from "./numbers.js";
import {
	endsClean,
	grouped,
	own,
	type Renderer,
	type ScanContext,
	said,
	startsClean,
	untouched,
} from "./scan_support.js";

/**
 * Email addresses, web addresses and alphanumeric codes in a form that can be said.
 * Letters that are spelled are written as capitals ("A B") so they are read as letter
 * names; digits are said one by one. Case is not spoken.
 *
 * K-02 (see ../contact/email.ts): a run of letters holding a charge or "free" word is
 * always spelled, so this layer can never say "nocharge" or "freegift" as a word.
 */

const EMAIL =
	/^([A-Za-z0-9][A-Za-z0-9._%+-]{0,63})@((?:[A-Za-z0-9-]{1,63}\.){1,6}[A-Za-z]{2,24})(?![\p{L}\p{N}@-])/u;
const URL_FORM =
	/^(https?:\/\/)?((?:[A-Za-z0-9-]{1,63}\.){1,6}[A-Za-z]{2,24})((?:\/[A-Za-z0-9._~%-]{1,40}){0,6})(\/)?/;
/** Without "http" or "www", a dotted name is a web address only with one of these endings. */
const KNOWN_ENDINGS = new Set(
	"com org net edu gov io co info biz us ca uk tt jm bb gy lc ag bs bz".split(
		" ",
	),
);
const CODE = /^[A-Za-z0-9]{1,12}(?:-[A-Za-z0-9]{1,12}){0,3}(?![\p{L}\p{N}])/u;
const SYMBOL_WORDS: Readonly<Record<string, string>> = {
	".": "dot",
	_: "underscore",
	"-": "dash",
	"+": "plus",
	"%": "percent",
	"~": "tilde",
};

function spell(ctx: ScanContext, run: string): string {
	return run
		.split("")
		.map((char) =>
			/\d/.test(char) ? digitWords(char, digitStyle(ctx)) : char.toUpperCase(),
		)
		.join(" ");
}

/** A run of letters is said as a word unless it is one letter or holds a K-02 word. */
function letters(ctx: ScanContext, run: string, forceSpell: boolean): string {
	const lower = run.toLowerCase();
	const asWord =
		!forceSpell &&
		run.length > 1 &&
		!SPELLED_DOMAIN_SUBSTRINGS.some((part) => lower.includes(part));
	return asWord ? lower : spell(ctx, run);
}

/** Says a label or path part: symbols by name, digit runs digit by digit, letter runs as above. */
function sayPart(ctx: ScanContext, part: string, forceSpell: boolean): string {
	const spoken: string[] = [];
	for (const run of part.match(/[A-Za-z]+|\d+|[^A-Za-z\d]/g) ?? []) {
		if (/^[A-Za-z]/.test(run)) spoken.push(letters(ctx, run, forceSpell));
		else if (/^\d/.test(run)) spoken.push(digitWords(run, digitStyle(ctx)));
		else spoken.push(own(SYMBOL_WORDS, run) ?? run);
	}
	return spoken.join(" ");
}

/** A domain label mixing letters and digits ("b2c") is spelled whole. */
function sayLabel(ctx: ScanContext, label: string): string {
	const mixed = /[A-Za-z]/.test(label) && /\d/.test(label);
	return sayPart(ctx, label, mixed);
}

const sayHost = (ctx: ScanContext, host: string) =>
	host
		.split(".")
		.map((label) =>
			label.toLowerCase() === "www" ? "W W W" : sayLabel(ctx, label),
		)
		.join(" dot ");

/** "info@example.com" is "info at example dot com". */
export const emailAt: Renderer = (ctx, at, window) => {
	if (!window.includes("@") || !startsClean(ctx.text, at)) return undefined;
	const match = EMAIL.exec(window);
	if (match === null) return undefined;
	const end = at + match[0].length;
	// A longer dotted name than the pattern takes: not understood, so not touched.
	if (/^\.[A-Za-z0-9]/.test(ctx.text.slice(end, end + 2))) return undefined;
	const local = sayPart(ctx, match[1] ?? "", ctx.options.spellEmailLocalPart);
	return said("email", end, `${local} at ${sayHost(ctx, match[2] ?? "")}`);
};

/** "www.example.com/quote" is "W W W dot example dot com slash quote". The scheme is not said. */
export const urlAt: Renderer = (ctx, at, window) => {
	if (!window.includes(".") || !startsClean(ctx.text, at)) return undefined;
	const match = URL_FORM.exec(window);
	if (match === null) return undefined;
	const [, scheme, host = "", pathRaw = ""] = match;
	const ending = host.slice(host.lastIndexOf(".") + 1).toLowerCase();
	const isWeb =
		scheme !== undefined ||
		host.toLowerCase().startsWith("www.") ||
		(KNOWN_ENDINGS.has(ending) && host === host.toLowerCase());
	if (!isWeb) return undefined;
	// A full stop that ends the sentence is not part of the address.
	const path = pathRaw.replace(/\.+$/, "");
	let length = match[0].length - (pathRaw.length - path.length);
	if (path !== pathRaw) length -= match[4] === undefined ? 0 : 1;
	const end = at + length;
	const rest = ctx.text.slice(end, end + 2);
	if (/^[?#&=][^\s]/.test(rest) || /^:\d/.test(rest)) {
		const tail = /^\S*/.exec(window.slice(length));
		return untouched(
			ctx,
			at,
			end + (tail?.[0].length ?? 0),
			"left_alone",
			"a web address with a query, fragment or port is not said",
		);
	}
	if (/^[\p{L}\p{N}@_]/u.test(rest)) return undefined;
	const parts = path.split("/").filter((part) => part.length > 0);
	const spoken = [
		sayHost(ctx, host),
		...parts.map((part) => sayPart(ctx, part, false)),
	].join(" slash ");
	return said("url", end, spoken);
};

/** Counts the places inside one group where letters turn into digits or back. */
function switches(group: string): number {
	return (group.match(/[A-Za-z]\d|\d[A-Za-z]/g) ?? []).length;
}

/**
 * "AB1234", "INV-2026-0042", "4B", "x7Kq2": spelled, with a pause at each hyphen. A token is
 * a code when it holds both letters and digits and either all its letters are capitals or
 * letters and digits alternate at least twice inside it. So "abc123", "iPhone15" and
 * "COVID-19" are not codes (a long capital word joined to a number is a word).
 */
export const codeAt: Renderer = (ctx, at, window) => {
	if (!startsClean(ctx.text, at)) return undefined;
	const match = CODE.exec(window);
	if (match === null) return undefined;
	const token = match[0];
	const end = at + token.length;
	if (!endsClean(ctx.text, end) || ctx.text[end] === "-") return undefined;
	if (!/[A-Za-z]/.test(token) || !/\d/.test(token)) return undefined;
	// "2026-11-21T10" is a timestamp, not a code.
	if (/^\d{4}-\d{2}-\d{2}/.test(token)) return undefined;
	// "COVID19", "ROOM12": four or more letters in a row are a word, not a code.
	if (/[A-Za-z]{4}/.test(token)) return undefined;
	const groups = token.split("-");
	const allCapitals = token === token.toUpperCase();
	if (!allCapitals && !groups.some((group) => switches(group) >= 2))
		return undefined;
	for (const [index, group] of groups.entries()) {
		const lettersOnly = /^[A-Za-z]+$/.test(group);
		// "24-HOUR": a number followed by a word is not a code.
		if (lettersOnly && /^\d+$/.test(groups[index - 1] ?? "")) return undefined;
	}
	return {
		kind: "code",
		end,
		pieces: grouped(groups.map((group) => spell(ctx, group))),
	};
};
