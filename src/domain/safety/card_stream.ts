import { couldBeginCard, isCardShaped } from "./card_brands.js";
import { hasCardWords, phoneAt } from "./complete_phone.js";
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
import { passesLuhn } from "./luhn.js";
import { CARD_REDACTION_MARK } from "./redact_card_numbers.js";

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
 * length). A window that only happens to pass Luhn redacts text and is no card; `digits` are
 * those of every input it redacted, so that a number not yet confirmed can be asked for again.
 *
 * S-1: digits that are no part of the card may stand between its parts ("one moment please", a 2
 * for no). The inputs are therefore joined twice: all of them, and without those of one or two
 * digits. S-4: unless it is about a card, a card's window never joins digits of one input across
 * ordinary words ("my number is ... and the address is ...").
 *
 * D-109, as amended by D-118, D-119 and D-122 (fix round 1): a complete phone said with phone
 * words ("my number is 416 555 0101") is atomic (complete_phone.ts). A window that overlaps it is
 * taken only when it holds all of it, beginning at or before its first digit or right after its
 * 1 / +cc (spaced or run together); it is then judged as any other window, on Luhn alone, wherever
 * it ends. A window that starts inside the phone, or takes only part of it, is refused. Card words
 * in any input the trail holds lift every phone: its digits are then digits like any others. The
 * phones are looked up through one map of the joined digits per input, so the trail stays linear.
 */

const MIN_CARD_DIGITS = 13;
const MAX_CARD_DIGITS = 19;
/** A thirteen-digit card is taken back only when whole inputs make it: a phone number and a few
 * more keys pass for one too often. */
const MIN_SHAPED_WINDOW = 14;
const TAIL_DIGITS = MAX_CARD_DIGITS - 1;
const START_RUN_DIGITS = 4;
/** An input of so few digits may be an answer ("one moment", 2 for no) and no part of a number. */
const SHORT_DIGITS = 2;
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
	/** The digits of every input redacted (this one's too), in order; "" when none is. */
	readonly digits: string;
}

/** A complete phone in a piece's digits: its first digit, the digits after its 1 / +cc, its end. */
interface PhoneSpan {
	start: number;
	leads: readonly number[];
	end: number;
}

interface Piece {
	seq: number;
	text: string;
	digits: string;
	/** Complete phones said with phone words (D-109); a window overlapping one is judged by them. */
	phones: readonly PhoneSpan[];
	/** Card words in the input: while it is held, no phone is atomic (D-122, R-4). */
	cardWords: boolean;
	/** Where in `digits` a card may begin: each run, and each group of four or more digits. */
	starts: readonly number[];
	/** Where in `digits` ordinary words stand between two of them. */
	breaks: readonly number[];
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
	const breaks: number[] = [];
	const phones: PhoneSpan[] = [];
	const cardWords = hasCardWords(text);
	let digits = "";
	for (const run of runs) {
		if (digits !== "") breaks.push(digits.length);
		starts.push(digits.length);
		const phone = phoneAt(text, run.tokens, cardWords);
		if (phone.groups > 0) {
			const size = run.tokens
				.slice(0, phone.groups)
				.reduce((sum, token) => sum + token.digits.length, 0);
			phones.push({
				start: digits.length,
				leads: phone.leads.map((lead) => digits.length + lead),
				end: digits.length + size,
			});
		}
		for (const token of run.tokens) {
			// Starts are pushed in order, so only the last can be this one.
			if (
				token.digits.length >= START_RUN_DIGITS &&
				starts[starts.length - 1] !== digits.length
			)
				starts.push(digits.length);
			digits += token.digits;
		}
	}
	return { seq, text, digits, phones, cardWords, starts, breaks };
}

/** The joined digits of the live pieces, with what judges a window over them, built once. */
interface Joined {
	readonly pieces: readonly Piece[];
	readonly digits: string;
	/** Where each piece begins in `digits`. */
	readonly at: readonly number[];
	/** The complete phones, placed in `digits`. */
	readonly phones: readonly PhoneSpan[];
	/** By digit: the index in `phones` of the phone that holds it, or -1. */
	readonly phoneOf: Int32Array;
	/** By digit: how many breaks (ordinary words inside one input) stand at or before it. */
	readonly breaksUpTo: Int32Array;
	/** Card words in a held input: no phone is atomic. */
	readonly lifted: boolean;
}

function joinedOf(pieces: readonly Piece[]): Joined {
	const digits = joined(pieces);
	const at = offsets(pieces);
	const phones: PhoneSpan[] = [];
	const phoneOf = new Int32Array(digits.length).fill(-1);
	const breaksUpTo = new Int32Array(digits.length + 1);
	pieces.forEach((piece, index) => {
		const base = at[index] ?? 0;
		for (const phone of piece.phones) {
			const placed = {
				start: base + phone.start,
				leads: phone.leads.map((lead) => base + lead),
				end: base + phone.end,
			};
			phoneOf.fill(
				phones.length,
				Math.max(0, placed.start),
				Math.min(digits.length, placed.end),
			);
			phones.push(placed);
		}
		for (const b of piece.breaks) breaksUpTo[base + b] = 1;
	});
	for (let i = 1; i < breaksUpTo.length; i++)
		breaksUpTo[i] = (breaksUpTo[i] ?? 0) + (breaksUpTo[i - 1] ?? 0);
	return {
		pieces,
		digits,
		at,
		phones,
		phoneOf,
		breaksUpTo,
		lifted: pieces.some((piece) => piece.cardWords),
	};
}

/**
 * D-109: whether `window` of the joined digits may be taken. One that overlaps a complete phone
 * must start at or before its first digit, or right after its 1 / +cc, and end at or after its
 * end; any other is judged as before. In O(1): only the phones that hold the window's first and
 * last digits can be cut by it.
 */
function phoneAllows(joint: Joined, { start, end }: Window): boolean {
	if (joint.lifted) return true;
	const first = joint.phones[joint.phoneOf[start] ?? -1];
	if (first && start !== first.start && !first.leads.includes(start))
		return false;
	const last = joint.phones[joint.phoneOf[end - 1] ?? -1];
	return last === undefined || last.end <= end;
}

const isShort = (piece: Piece): boolean => piece.digits.length <= SHORT_DIGITS;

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

/** The window joins no digits of one input across ordinary words. */
function unbroken(joint: Joined, { start, end }: Window): boolean {
	return (
		(joint.breaksUpTo[end - 1] ?? 0) - (joint.breaksUpTo[start] ?? 0) === 0
	);
}

/**
 * Windows of a known card's shape that begin where a card may begin and end after `prior`; unless
 * `about` a card, none that joins digits across ordinary words.
 */
function shapedWindows(joint: Joined, prior: number, about: boolean): Window[] {
	const { digits } = joint;
	const starts = new Set<number>();
	joint.at.forEach((from, index) => {
		for (const at of joint.pieces[index]?.starts ?? []) {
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
			if (
				isCardShaped(digits.slice(start, end)) &&
				(about || unbroken(joint, { start, end })) &&
				phoneAllows(joint, { start, end })
			)
				found.push({ start, end });
	return found;
}

/** The cards in the joined digits: whole inputs that make one, else windows of a card's shape. */
function cardWindows(joint: Joined, prior: number, about: boolean): Window[] {
	const { digits, pieces } = joint;
	const from = exactFrom(pieces);
	const whole = { start: joint.at[from] ?? 0, end: digits.length };
	return from >= 0 &&
		isCardShaped(digits.slice(whole.start)) &&
		(about || unbroken(joint, whole)) &&
		phoneAllows(joint, whole)
		? [whole]
		: shapedWindows(joint, prior, about);
}

interface Found {
	burned: Set<Piece>;
	windows: string[];
	cards: string[];
}

/** What `fresh`, the last of `pieces`, completes. After a lead-in (`ledIn`) only a card counts. */
function completed(
	pieces: readonly Piece[],
	about: boolean,
	ledIn: boolean,
): Found {
	const joint = joinedOf(pieces);
	const { digits } = joint;
	const prior = digits.length - (pieces.at(-1)?.digits.length ?? 0);
	const cards = cardWindows(joint, prior, about);
	const spent = pieces
		.slice(0, -1)
		.findLastIndex((piece) => piece.spent === true);
	const windows = ledIn
		? cards
		: [
				...cards,
				...luhnWindows(digits, joint.at[spent + 1] ?? 0, prior).filter(
					(window) => phoneAllows(joint, window),
				),
			];
	const under = piecesUnder(pieces, windows);
	return {
		burned: new Set(pieces.filter((_piece, index) => under.has(index))),
		windows: windows.map((w) => digits.slice(w.start, w.end)),
		cards: cards.map((w) => digits.slice(w.start, w.end)),
	};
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

/** The last digits: as many of short inputs, and as many of the others, as a card has but one. */
function tail(pieces: readonly Piece[]): Piece[] {
	const kept = [...pieces];
	const count = (short: boolean) =>
		joined(kept.filter((piece) => isShort(piece) === short)).length;
	for (;;) {
		const first = kept[0];
		const cut = count(false) - TAIL_DIGITS;
		if (first === undefined || (cut <= 0 && count(true) <= TAIL_DIGITS))
			return kept;
		kept.shift();
		if (isShort(first) || cut <= 0 || first.digits.length - cut <= SHORT_DIGITS)
			continue;
		kept.unshift({
			...first,
			digits: first.digits.slice(cut),
			starts: first.starts.filter((s) => s >= cut).map((s) => s - cut),
			breaks: first.breaks.filter((b) => b > cut).map((b) => b - cut),
			// A phone cut into keeps its place: no window may then take what is left of it.
			phones: first.phones
				.filter((phone) => phone.end > cut)
				.map((phone) => ({
					start: phone.start - cut,
					leads: phone.leads.map((lead) => lead - cut),
					end: phone.end - cut,
				})),
		});
	}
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
/** Only separators and fillers stand after a mark: the input ends with it. */
const MARK_END = new RegExp(
	String.raw`^(?:[\s.,/!?;:\-]|\b(?:${SEPARATOR}|${FILLER})\b)*$`,
	"i",
);

/**
 * "No, it's 416..." is a new number. Only a digit-only input, or one whose digits start the text,
 * continues a card split across turns (and a mark, D-126).
 */
function leads(text: string, run: DigitRun): boolean {
	const prefix = text.slice(0, run.start);
	return (
		digitOnly(text) ||
		/^\[keypad:/i.test(text) ||
		(prefix.length <= MAX_GAP_CHARS && new RegExp(`^${GAP}$`, "i").test(prefix))
	);
}

export class CardDigitTrail {
	private pieces: Piece[] = [];
	private quiet = 0;
	/** The last input ended with a card mark (D-126). */
	private marked = false;

	/** Live digits were given in a sentence about a card. */
	get aboutCard(): boolean {
		return this.pieces.some((piece) => aboutACard(piece.text));
	}

	/**
	 * D-126 (fail closed): after a mark, the digits that continue it are masked too. A spoken input
	 * that follows a spoken one ending with a mark, and whose digits start it (as a card's next part
	 * would), has its leading run masked, whatever the windows found. A keypad entry (`keyed`) is a
	 * key event of its own: its digits join a card only through the windows, as before.
	 */
	push(seq: number, text: string, keyed = false): TrailPush {
		const marked = this.marked && !keyed;
		const out = this.screen(seq, text);
		const run = digitRuns(text)[0];
		const continued =
			marked && out.text === text && run !== undefined && leads(text, run);
		const result = continued
			? {
					...out,
					text: `${text.slice(0, run.start)}${CARD_REDACTION_MARK}${text.slice(run.end)}`,
					redactions: out.redactions + 1,
					digits: out.digits === "" ? run.digits : out.digits,
				}
			: out;
		const mark = result.text.lastIndexOf(CARD_REDACTION_MARK);
		this.marked =
			!keyed &&
			mark >= 0 &&
			MARK_END.test(result.text.slice(mark + CARD_REDACTION_MARK.length));
		return result;
	}

	private screen(seq: number, text: string): TrailPush {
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
			digits: "",
		};
		const first = kept[0];
		if (first === undefined) return this.noDigits(untouched);
		const fresh = pieceOf(seq, text, kept);
		const continues = leads(text, first);
		const ledIn = !continues && this.ledIn(fresh, kept);
		if (!continues && !ledIn) {
			// "I have 2 decks" is no new number: what was begun may still go on (S-1).
			const aside = isShort(fresh) && this.pieces.length > 0;
			if (aside && !aboutACard(text)) return this.noDigits(untouched);
			if (!aside || !this.aboutCard) this.pieces = [];
		}
		this.quiet = 0;
		const all = [...this.pieces, fresh];
		const about = all.some((piece) => aboutACard(piece.text));
		const found = completed(all, about, ledIn);
		const long = all.filter((piece) => !isShort(piece));
		if (long.length > 1 && long.length < all.length && !isShort(fresh)) {
			const without = completed(long, about, ledIn);
			for (const piece of without.burned) found.burned.add(piece);
			found.windows.push(...without.windows);
			found.cards.push(...without.cards);
		}
		const { burned } = found;
		if (burned.size === 0) {
			this.pieces = tail(all);
			return untouched;
		}
		// By chance ("416 555 0123", then the first half of a card): redacted, and kept in mind, so
		// that the second half still completes the card.
		this.pieces = tail(
			found.cards.length > 0
				? all.filter((piece) => !burned.has(piece))
				: all.map((piece) =>
						burned.has(piece)
							? { ...piece, text: redactDigitRuns(piece.text), spent: true }
							: piece,
					),
		);
		const from = exactFrom(all);
		return {
			text: burned.has(fresh) ? redactDigitRuns(text) : text,
			redactions: new Set(found.windows).size,
			burned: [...burned]
				.filter((piece) => piece !== fresh)
				.map((piece) => ({
					seq: piece.seq,
					text: redactDigitRuns(piece.text),
				})),
			card_parts:
				from < 0 ? [] : all.slice(from, -1).map((piece) => piece.digits),
			cards: [...new Set(found.cards)],
			digits: joined(all.filter((piece) => burned.has(piece))),
		};
	}

	/** An input that adds no digit; eight in a row and nothing is live any more. */
	private noDigits(untouched: TrailPush): TrailPush {
		this.quiet += 1;
		if (this.quiet >= QUIET_INPUTS_THAT_CLEAR) this.pieces = [];
		return untouched;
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
			shapedWindows(joinedOf(all), prior, true).length > 0 ||
			(digits.length <= MAX_CARD_DIGITS && couldBeginCard(digits))
		);
	}
}
