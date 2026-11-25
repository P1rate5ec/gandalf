import { digitRuns } from "./digit_runs.js";
import { normalizeSpokenText } from "./normalize_text.js";
import { CARD_REDACTION_MARK } from "./redact_card_numbers.js";

/*
 * Where the digits of a completed card still stand. `cards` are the digits of the card as the
 * caller gave it; a piece of it in any other text (a tool argument, a read-back, a stored phone
 * number) is found by its digits and replaced by the card mark. A number is the card's when it is
 * a whole piece of it of 5 or more digits, or when 7 or more digits in a row are the same (a
 * country code or extra digits may stand around them): another phone number is not.
 */

const WHOLE_PIECE_DIGITS = 5;
/** The shortest phone number; also the least that says a longer number was made of the card. */
const SHARED_DIGITS = 7;
const MAX_DEPTH = 32;

const WHOLE_UUID =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const WHOLE_TIME =
	/^\d{4}-\d\d-\d\d(?:T\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:?\d\d)?)?$/;

interface Span {
	start: number;
	end: number;
}

/** The parts of `digits` that are pieces of `card`. */
function piecesIn(digits: string, card: string): Span[] {
	if (digits.length >= WHOLE_PIECE_DIGITS && card.includes(digits))
		return [{ start: 0, end: digits.length }];
	const spans: Span[] = [];
	let start = 0;
	while (start + SHARED_DIGITS <= digits.length) {
		let length = 0;
		while (
			start + length < digits.length &&
			card.includes(digits.slice(start, start + length + 1))
		)
			length++;
		if (length < SHARED_DIGITS) start++;
		else {
			spans.push({ start, end: start + length });
			start += length;
		}
	}
	return spans;
}

/** A number (a phone as stored or captured) made of a card's digits. */
export function isMadeOfCard(
	number: string,
	cards: readonly string[],
): boolean {
	const digits = number.replace(/\D/g, "");
	return (
		digits.length >= SHARED_DIGITS &&
		cards.some((card) => piecesIn(digits, card).length > 0)
	);
}

/** `text` with every piece of the cards replaced by the mark; unchanged when it holds none. */
export function maskCardDigits(text: string, cards: readonly string[]): string {
	if (cards.length === 0) return text;
	const normal = normalizeSpokenText(text);
	const cuts: Span[] = [];
	for (const run of digitRuns(normal)) {
		const spans = cards.flatMap((card) => piecesIn(run.digits, card));
		if (spans.length === 0) continue;
		let at = 0;
		let open: Span | undefined;
		for (const token of run.tokens) {
			const from = at;
			at += token.digits.length;
			if (!spans.some((s) => s.start < at && s.end > from)) {
				open = undefined;
				continue;
			}
			// Tokens side by side are one cut.
			if (open !== undefined) open.end = token.end;
			else {
				open = { start: token.start, end: token.end };
				cuts.push(open);
			}
		}
	}
	if (cuts.length === 0) return text;
	let out = "";
	let cursor = 0;
	for (const cut of cuts) {
		out += normal.slice(cursor, cut.start) + CARD_REDACTION_MARK;
		cursor = cut.end;
	}
	return out + normal.slice(cursor);
}

/**
 * The same for any JSON value: every string and key in it, and a number made of the card. An
 * identifier or a time is never one. `changed` says whether anything was replaced.
 */
export function maskCardDigitsDeep(
	value: unknown,
	cards: readonly string[],
	depth = 0,
): { value: unknown; changed: boolean } {
	if (cards.length === 0) return { value, changed: false };
	if (depth > MAX_DEPTH) return { value: null, changed: value !== null };
	if (typeof value === "string") {
		if (WHOLE_UUID.test(value) || WHOLE_TIME.test(value))
			return { value, changed: false };
		const text = maskCardDigits(value, cards);
		return { value: text, changed: text !== value };
	}
	if (typeof value === "number")
		return isMadeOfCard(String(value), cards)
			? { value: CARD_REDACTION_MARK, changed: true }
			: { value, changed: false };
	let changed = false;
	const inner = (item: unknown): unknown => {
		const masked = maskCardDigitsDeep(item, cards, depth + 1);
		changed ||= masked.changed;
		return masked.value;
	};
	if (Array.isArray(value)) {
		const items = value.map(inner);
		return { value: changed ? items : value, changed };
	}
	if (value === null || typeof value !== "object")
		return { value, changed: false };
	const entries = Object.entries(value).map(
		([key, item]) => [inner(key), inner(item)] as const,
	);
	return { value: changed ? Object.fromEntries(entries) : value, changed };
}
