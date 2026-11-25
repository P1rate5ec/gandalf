import { couldBeginCard, isCardShaped } from "./card_brands.js";
import {
	type DigitRun,
	digitOnly,
	digitRuns,
	FILLER,
	GAP,
	MAX_GAP_CHARS,
	redactDigitRuns,
	SEPARATOR,
} from "./digit_runs.js";
import { passesLuhn } from "./redact_card_numbers.js";

export { type DigitRun, digitRuns } from "./digit_runs.js";

/**
 * Card digits the per-turn redactor misses, kept out of a provider request.
 *
 * The per-turn redactor needs a Luhn-valid 13 to 19 digit run inside one utterance,
 * and the cross-turn check joins only two consecutive speech turns. A number split
 * across three or more turns, a keypad entry in the middle, a digit word glued to
 * digits ("four111"), or digits split by a filler ("uh") can otherwise be sent on.
 *
 * This buffer keeps at most 18 live digits from caller inputs. A new input is joined
 * with that tail. Any 13 to 19 digit window that passes Luhn and uses at least one
 * new digit burns every input that contributed: its digit runs are replaced by the
 * card mark, and those digits leave the buffer. A phone number stays unless later
 * digits complete a card with it.
 *
 * A run starts the buffer only when it holds at least 4 digits, or the whole input
 * is digit material (a keypad entry, "#" and "*" included, or "4111" on its own), or its
 * sentence is about a card ("my card starts with a 4"). A later input's shorter run
 * continues a live buffer. An input that puts a lead-in before its digits ("and it's 9903")
 * continues only digits given in a sentence about a card, and only to a whole card: an
 * ordinary "it's ..." is a new number. Eight inputs with no digit run clear the buffer.
 *
 * `cards` says which of the joined digits ARE the card, so that a number saved from them can be
 * withdrawn: the whole inputs that make one exactly, else a window that begins where an input's
 * digits (or a group of four or more) begin; either way of a known card's shape (issuer prefix and
 * length). A window that only happens to pass Luhn redacts text, and withdraws no phone number.
 */

const MIN_CARD_DIGITS = 13;
const MAX_CARD_DIGITS = 19;
/** A thirteen-digit card is taken back only when whole inputs make it: a phone number and a few
 * more keys pass for one too often. */
const MIN_SHAPED_WINDOW = 14;
const TAIL_DIGITS = MAX_CARD_DIGITS - 1;
const START_RUN_DIGITS = 4;
const QUIET_INPUTS_THAT_CLEAR = 8;
/** The lengths of phone numbers: after a lead-in such digits are a new number, not a card's. */
const PHONE_LENGTHS: ReadonlySet<number> = new Set([7, 10, 11]);

export interface TrailPush {
	readonly text: string;
	readonly redactions: number;
	/** Earlier inputs whose digits completed a card and must be rewritten. */
	readonly burned: readonly { seq: number; text: string }[];
	/**
	 * The digits of the earlier inputs that, whole and in order, make up one card with this
	 * input's; empty when no such exact run exists (a window may also end inside an input).
	 */
	readonly card_parts: readonly string[];
	/** The digits of the card (or cards) completed, as the caller gave them. */
	readonly cards: readonly string[];
}

interface Piece {
	seq: number;
	text: string;
	digits: string;
	/** Where in `digits` a card may begin: each run, and each group of four or more digits. */
	starts: readonly number[];
	/** Redacted by a window that was no card's: only a window of a card's shape may use it again. */
	spent?: boolean;
}

interface Window {
	start: number;
	end: number;
}

const ABOUT_A_CARD = /\b(?:card|visa|mastercard|amex|credit|debit)\b/i;
/** Words a caller puts before or after the next part of a number already begun. */
const LEAD_IN = new RegExp(
	String.raw`^(?:[\s.,/\-!?;:*#]|\b(?:${SEPARATOR}|${FILLER}|okay|ok|so|yes|yeah|right|now|it's|it’s|its|it is|is|are|that's|the|rest|of it|last|next|second|third|final|part|bit|digits?|numbers|please|thanks|thank you)\b)*$`,
	"i",
);
/** "the last four are ...": a count of digits, not a digit. */
const COUNTS_DIGITS = /\b(?:last|next|first|other|final)\s+$/i;

/** The sentence is about a payment card. */
export function aboutACard(text: string): boolean {
	return ABOUT_A_CARD.test(text);
}

function isCount(text: string, run: DigitRun): boolean {
	return (
		run.digits.length === 1 && COUNTS_DIGITS.test(text.slice(0, run.start))
	);
}

function pieceOf(seq: number, text: string, runs: readonly DigitRun[]): Piece {
	const starts: number[] = [];
	let digits = "";
	for (const run of runs) {
		starts.push(digits.length);
		for (const token of run.tokens) {
			if (
				token.digits.length >= START_RUN_DIGITS &&
				!starts.includes(digits.length)
			)
				starts.push(digits.length);
			digits += token.digits;
		}
	}
	return { seq, text, digits, starts };
}

const joined = (pieces: readonly Piece[]): string =>
	pieces.map((piece) => piece.digits).join("");

/** Where each piece begins in the joined digits. */
function offsets(pieces: readonly Piece[]): number[] {
	let at = 0;
	return pieces.map((piece) => {
		const from = at;
		at += piece.digits.length;
		return from;
	});
}

/** The first piece from which all of `pieces`, whole, are exactly one card; -1 when none is. */
function exactFrom(pieces: readonly Piece[]): number {
	for (let from = 0; from < pieces.length - 1; from++) {
		const digits = joined(pieces.slice(from));
		if (
			digits.length >= MIN_CARD_DIGITS &&
			digits.length <= MAX_CARD_DIGITS &&
			passesLuhn(digits)
		)
			return from;
	}
	return -1;
}

/** Windows of a known card's shape that begin where a card may begin and end after `prior`. */
function shapedWindows(pieces: readonly Piece[], prior: number): Window[] {
	const digits = joined(pieces);
	const starts = new Set<number>();
	offsets(pieces).forEach((from, index) => {
		for (const at of pieces[index]?.starts ?? []) {
			// "oh 4111 ...": a zero is never a card's first digit.
			let start = from + at;
			while (digits[start] === "0") start++;
			starts.add(start);
		}
	});
	const found: Window[] = [];
	for (const start of starts)
		for (
			let end = Math.max(start + MIN_SHAPED_WINDOW, prior + 1);
			end <= Math.min(digits.length, start + MAX_CARD_DIGITS);
			end++
		)
			if (isCardShaped(digits.slice(start, end))) found.push({ start, end });
	return found;
}

function luhnWindows(digits: string, first: number, prior: number): Window[] {
	const found: Window[] = [];
	for (let start = first; start < digits.length; start++)
		for (
			let end = Math.max(start + MIN_CARD_DIGITS, prior + 1);
			end <= Math.min(digits.length, start + MAX_CARD_DIGITS);
			end++
		)
			if (passesLuhn(digits.slice(start, end))) found.push({ start, end });
	return found;
}

function tail(pieces: readonly Piece[]): Piece[] {
	let count = joined(pieces).length;
	const kept = [...pieces];
	while (count > TAIL_DIGITS && kept.length > 0) {
		const first = kept[0];
		if (first === undefined) break;
		if (first.digits.length <= count - TAIL_DIGITS) {
			count -= first.digits.length;
			kept.shift();
			continue;
		}
		const cut = count - TAIL_DIGITS;
		kept[0] = {
			...first,
			digits: first.digits.slice(cut),
			starts: first.starts.filter((s) => s >= cut).map((s) => s - cut),
		};
		count = TAIL_DIGITS;
	}
	return kept;
}

/** The pieces (by index) that hold a digit of one of `windows`. */
function piecesUnder(
	pieces: readonly Piece[],
	windows: readonly Window[],
): Set<number> {
	const under = new Set<number>();
	offsets(pieces).forEach((start, index) => {
		const end = start + (pieces[index]?.digits.length ?? 0);
		if (windows.some((w) => start < w.end && end > w.start)) under.add(index);
	});
	return under;
}

/**
 * One call's rolling digit tail. `seq` is the caller's index for the input.
 */
export class CardDigitTrail {
	private pieces: Piece[] = [];
	private quiet = 0;

	/** Live digits were given in a sentence about a card. */
	get aboutCard(): boolean {
		return this.pieces.some((piece) => aboutACard(piece.text));
	}

	push(seq: number, text: string): TrailPush {
		const runs = digitRuns(text).filter((run) => !isCount(text, run));
		const starts =
			this.pieces.length > 0 || digitOnly(text) || aboutACard(text);
		const kept = runs.filter(
			(run) => run.digits.length >= START_RUN_DIGITS || starts,
		);
		const untouched = {
			text,
			redactions: 0,
			burned: [],
			card_parts: [],
			cards: [],
		};
		const first = kept[0];
		if (first === undefined) {
			this.quiet += 1;
			if (this.quiet >= QUIET_INPUTS_THAT_CLEAR) this.pieces = [];
			return untouched;
		}
		this.quiet = 0;
		const fresh = pieceOf(seq, text, kept);
		// "No, it's 416..." is a new number. Only a digit-only input, or one
		// whose digits start the text, continues a card split across turns.
		const prefix = text.slice(0, first.start);
		const continues =
			digitOnly(text) ||
			/^\[keypad:/i.test(text) ||
			(prefix.length <= MAX_GAP_CHARS &&
				new RegExp(`^${GAP}$`, "i").test(prefix));
		const ledIn = !continues && this.ledIn(fresh, kept);
		if (!continues && !ledIn) this.pieces = [];
		const all = [...this.pieces, fresh];
		const prior = joined(this.pieces).length;
		const digits = joined(all);
		const from = exactFrom(all);
		const shaped = shapedWindows(all, prior);
		const whole = {
			start: offsets(all)[from] ?? 0,
			end: digits.length,
		};
		const exact = from >= 0 && isCardShaped(digits.slice(whole.start));
		const cards = exact ? [whole] : shaped;
		// After a lead-in only a card burns: the joined digits are the caller's word for it.
		const spent = this.pieces.findLastIndex((piece) => piece.spent === true);
		const windows = ledIn
			? cards
			: [...cards, ...luhnWindows(digits, offsets(all)[spent + 1] ?? 0, prior)];
		if (windows.length === 0) {
			this.pieces = tail(all);
			return untouched;
		}
		const burned = piecesUnder(all, windows);
		const prior_texts = new Map<number, string>();
		this.pieces.forEach((piece, index) => {
			if (burned.has(index))
				prior_texts.set(piece.seq, redactDigitRuns(piece.text));
		});
		const currentBurned = burned.has(all.length - 1);
		// By chance ("416 555 0123", then the first half of a card): redacted, and kept in mind, so
		// that the second half still completes the card.
		this.pieces = tail(
			cards.length > 0
				? all.filter((_piece, index) => !burned.has(index))
				: all.map((piece, index) =>
						burned.has(index)
							? { ...piece, text: redactDigitRuns(piece.text), spent: true }
							: piece,
					),
		);
		return {
			text: currentBurned ? redactDigitRuns(text) : text,
			redactions: new Set(windows.map((w) => `${w.start}-${w.end}`)).size,
			burned: [...prior_texts].map(([s, t]) => ({ seq: s, text: t })),
			card_parts:
				from < 0 ? [] : all.slice(from, -1).map((piece) => piece.digits),
			cards: [...new Set(cards.map((w) => digits.slice(w.start, w.end)))],
		};
	}

	/**
	 * A whole card was given in one input: the inputs that hold pieces of it ("5425 2334", then
	 * the number again from its start) leave the buffer and are to be rewritten.
	 */
	forget(cards: readonly string[]): { seq: number; text: string }[] {
		const under = new Set<number>();
		for (let from = 0; from < this.pieces.length; from++)
			for (let to = this.pieces.length; to > from; to--) {
				const digits = joined(this.pieces.slice(from, to));
				if (
					digits.length < START_RUN_DIGITS ||
					!cards.some((card) => card.includes(digits))
				)
					continue;
				for (let index = from; index < to; index++) under.add(index);
				break;
			}
		const texts = this.pieces
			.filter((_piece, index) => under.has(index))
			.map(({ seq, text }) => ({ seq, text: redactDigitRuns(text) }));
		this.pieces = this.pieces.filter((_piece, index) => !under.has(index));
		return texts;
	}

	/** The two-turn redactor rewrote an input already stored here. */
	noteRewrite(seq: number, text: string): void {
		const piece = pieceOf(seq, text, digitRuns(text));
		this.pieces = this.pieces.filter((p) => p.seq !== seq);
		if (piece.digits.length >= START_RUN_DIGITS || this.pieces.length > 0)
			this.pieces.push(piece);
		this.pieces = tail(this.pieces);
	}

	/** A lead-in, one run of digits and nothing else, that can still belong to the card begun. */
	private ledIn(fresh: Piece, runs: readonly DigitRun[]): boolean {
		const run = runs[0];
		if (run === undefined || runs.length > 1 || !this.aboutCard) return false;
		const before = fresh.text
			.slice(0, run.start)
			.replace(/\b(?:two|three|four|five|six|eight)\b/gi, "");
		if (!LEAD_IN.test(before) || !LEAD_IN.test(fresh.text.slice(run.end)))
			return false;
		const all = [...this.pieces, fresh];
		const digits = joined(all);
		const from = exactFrom(all);
		// A phone number after a lead-in joins only what is a card in every way.
		if (from >= 0 && isCardShaped(joined(all.slice(from)))) return true;
		if (PHONE_LENGTHS.has(fresh.digits.length)) return false;
		const prior = digits.length - fresh.digits.length;
		return (
			shapedWindows(all, prior).length > 0 ||
			(digits.length <= MAX_CARD_DIGITS && couldBeginCard(digits))
		);
	}
}
