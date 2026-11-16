/**
 * The untrusted-text envelope (owner tool server specification, section 7, OW-16; the
 * K-09 helper wave 4 reuses). Every string a caller or a contact record supplied leaves
 * the owner side only inside an envelope: structured as `{ untrusted, source, record_id,
 * text }`, and in a text block between `<untrusted source=... id=... nonce=...>` and
 * `</untrusted nonce=...>`, with a fresh nonce per result.
 *
 * Cleaning: anything that is not a string becomes "" (never coerced, so a hostile
 * `toString` is not called). Then one left-to-right pass: terminal escape sequences go
 * whole, with their payload; every line break or tab becomes one space; lone
 * surrogates, control and format characters (bidirectional controls, zero-width
 * characters, Unicode tag characters) and other invisible characters are dropped;
 * look-alike angle brackets become ASCII `<` and `>`. The result is cut to 2,000 UTF-16
 * units without splitting a surrogate pair. Escaping (`&`, `<`, `>` only) comes after
 * the cap, so an entity is never cut in half. cleanedView is the same pass, uncapped,
 * with offsets, for masking. Pure and deterministic.
 */

export const UNTRUSTED_TEXT_MAX_CHARS = 2000;

export interface UntrustedEnvelope {
	readonly untrusted: true;
	/** `table.column` the text was read from. */
	readonly source: string;
	readonly record_id: string;
	/** Cleaned, capped and escaped. */
	readonly text: string;
}

const SOURCE_PATTERN = /^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/;
const RECORD_ID_PATTERN = /^[A-Za-z0-9._:-]{1,64}$/;
const NONCE_PATTERN = /^[0-9a-f]{16,64}$/;

/**
 * Terminal escape sequences, 7-bit and 8-bit: string commands (OSC, DCS, SOS, PM, APC)
 * with their payload up to a terminator or the next control character; control sequences
 * (CSI) with parameters; any other escape with its intermediate and final bytes.
 */
const ESCAPE_SEQUENCE =
	// biome-ignore lint/suspicious/noControlCharactersInRegex: matching terminal control characters is the purpose
	/(?:\x1b[\]PX^_]|[\x90\x98\x9d-\x9f])[^\x00-\x1f\x7f-\x9f]*(?:\x07|\x1b\\|\x9c)?|(?:\x1b\[|\x9b)[\x30-\x3f]*[\x20-\x2f]*[\x40-\x7e]?|\x1b[\x20-\x2f]*[\x30-\x7e]?/u;
const LINE_BREAK = /\r\n|[\t\n\v\f\r\x85\u{2028}\u{2029}]/u;
/**
 * Lone surrogates; control and format characters (bidirectional controls, zero-width
 * characters, Unicode tag characters); and every default-ignorable code point, the
 * invisible characters outside those categories too (variation selectors, an encoding
 * channel for hidden text; the combining grapheme joiner; Hangul fillers).
 */
const REMOVED = /\p{Cs}|[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/u;

const LEFT_ANGLE_LOOKALIKES = [
	0x02c2, 0x02f1, 0x1438, 0x2039, 0x2329, 0x276c, 0x276e, 0x2770, 0x27e8,
	0x27ea, 0x29fc, 0x3008, 0x300a, 0xfe3d, 0xfe3f, 0xfe64, 0xff1c,
];
const RIGHT_ANGLE_LOOKALIKES = [
	0x02c3, 0x02f2, 0x1433, 0x203a, 0x232a, 0x276d, 0x276f, 0x2771, 0x27e9,
	0x27eb, 0x29fd, 0x3009, 0x300b, 0xfe3e, 0xfe40, 0xfe65, 0xff1e,
];
const ANGLE_FOLD: ReadonlyMap<string, string> = new Map([
	...LEFT_ANGLE_LOOKALIKES.map(
		(code) => [String.fromCodePoint(code), "<"] as const,
	),
	...RIGHT_ANGLE_LOOKALIKES.map(
		(code) => [String.fromCodePoint(code), ">"] as const,
	),
]);
const ANGLE_LOOKALIKE = `[${[...ANGLE_FOLD.keys()].join("")}]`;

/**
 * One left-to-right pass: at each position the first alternative that matches wins, so
 * an escape sequence goes whole before its bytes could be taken one by one. Group 1 is a
 * line break (becomes a space), group 2 a look-alike angle bracket (folded); any other
 * match is removed.
 */
const CLEAN_TOKEN = new RegExp(
	`(?:${ESCAPE_SEQUENCE.source})|(${LINE_BREAK.source})|(?:${REMOVED.source})|(${ANGLE_LOOKALIKE})`,
	"gu",
);

function replacementFor(lineBreak: unknown, angle: unknown): string {
	if (lineBreak !== undefined) return " ";
	return typeof angle === "string" ? (ANGLE_FOLD.get(angle) ?? "") : "";
}

function capLength(text: string): string {
	if (text.length <= UNTRUSTED_TEXT_MAX_CHARS) return text;
	const cut = text.slice(0, UNTRUSTED_TEXT_MAX_CHARS);
	const last = cut.charCodeAt(cut.length - 1);
	return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
}

/** The cleaned, capped text, not escaped. Not a string: "". Idempotent. */
export function cleanUntrustedText(value: unknown): string {
	if (typeof value !== "string") return "";
	return capLength(
		value.replace(CLEAN_TOKEN, (_match, lineBreak, angle) =>
			replacementFor(lineBreak, angle),
		),
	);
}

/**
 * The same cleaning, NOT capped, with where each UTF-16 unit of the result came from:
 * unit i of `text` stands for `source.slice(starts[i], ends[i])`. Masking finds digit
 * runs and emails on this text, so a character the cleaner removes can never split one.
 */
export interface CleanedView {
	readonly text: string;
	readonly starts: readonly number[];
	readonly ends: readonly number[];
}

export function cleanedView(source: string): CleanedView {
	let text = "";
	const starts: number[] = [];
	const ends: number[] = [];
	const keep = (from: number, to: number) => {
		text += source.slice(from, to);
		for (let index = from; index < to; index++) {
			starts.push(index);
			ends.push(index + 1);
		}
	};
	let cursor = 0;
	for (const match of source.matchAll(CLEAN_TOKEN)) {
		keep(cursor, match.index);
		cursor = match.index + match[0].length;
		const replacement = replacementFor(match[1], match[2]);
		if (replacement !== "") {
			text += replacement;
			starts.push(match.index);
			ends.push(cursor);
		}
	}
	keep(cursor, source.length);
	return { text, starts, ends };
}

function escapeMarkup(text: string): string {
	return text
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;");
}

function unescapeMarkup(text: string): string {
	return text.replace(/&(lt|gt|amp);/g, (_entity, name: string) =>
		name === "lt" ? "<" : name === "gt" ? ">" : "&",
	);
}

function checkLabels(source: unknown, recordId: unknown): void {
	if (typeof source !== "string" || !SOURCE_PATTERN.test(source)) {
		throw new TypeError("untrusted text: source must be table.column");
	}
	if (typeof recordId !== "string" || !RECORD_ID_PATTERN.test(recordId)) {
		throw new TypeError(
			"untrusted text: record_id must be 1 to 64 letters, digits or . _ : -",
		);
	}
}

/** Wraps caller- or contact-supplied text; throws on a malformed source or record id. */
export function wrapUntrustedText(input: {
	source: string;
	record_id: string;
	text: unknown;
}): UntrustedEnvelope {
	checkLabels(input.source, input.record_id);
	return {
		untrusted: true,
		source: input.source,
		record_id: input.record_id,
		text: escapeMarkup(cleanUntrustedText(input.text)),
	};
}

/**
 * The text block for one envelope. Throws on a malformed nonce, and on an envelope that
 * wrapUntrustedText would not have produced (a hand-built one with raw markup).
 */
export function renderUntrustedBlock(
	envelope: UntrustedEnvelope,
	nonce: string,
): string {
	if (typeof nonce !== "string" || !NONCE_PATTERN.test(nonce)) {
		throw new TypeError(
			"untrusted text: nonce must be 16 to 64 lower-case hexadecimal characters",
		);
	}
	if (envelope?.untrusted !== true || typeof envelope.text !== "string") {
		throw new TypeError("untrusted text: not an envelope");
	}
	const canonical = wrapUntrustedText({
		source: envelope.source,
		record_id: envelope.record_id,
		text: unescapeMarkup(envelope.text),
	});
	if (canonical.text !== envelope.text) {
		throw new TypeError(
			"untrusted text: the envelope's text was not produced by wrapUntrustedText",
		);
	}
	return `<untrusted source=${canonical.source} id=${canonical.record_id} nonce=${nonce}>${canonical.text}</untrusted nonce=${nonce}>`;
}
