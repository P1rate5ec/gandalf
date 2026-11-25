import { CARD_REDACTION_MARK, passesLuhn } from "./redact_card_numbers.js";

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
 * is digit material (a keypad entry, or "4111" on its own), or it ends a sentence about
 * a card ("my card is 4"). A later input's shorter run continues a live buffer. Eight inputs with no digit run clear the buffer.
 */

const MIN_CARD_DIGITS = 13;
const MAX_CARD_DIGITS = 19;
const TAIL_DIGITS = MAX_CARD_DIGITS - 1;
const START_RUN_DIGITS = 4;
const QUIET_INPUTS_THAT_CLEAR = 8;
const MAX_GAP_CHARS = 24;

const DIGIT_WORD = "zero|oh|one|two|three|four|five|six|seven|eight|nine";
const FILLER = "uh|um|er|ah|hmm";
const SEPARATOR = "dash|hyphen|slash|dot|and|then|space|comma";
const GAP = String.raw`(?:[\s.,/\-!?]+|\b(?:${SEPARATOR}|${FILLER})\b\s*)*`;

const TOKEN = new RegExp(
	String.raw`\b(?:double|triple)\s+(?:${DIGIT_WORD})\b|(?:${DIGIT_WORD})+\d+|\d+(?:${DIGIT_WORD})+|\b(?:${DIGIT_WORD})\b|\d+`,
	"gi",
);

const WORD_DIGIT: Readonly<Record<string, string>> = {
	zero: "0",
	oh: "0",
	one: "1",
	two: "2",
	three: "3",
	four: "4",
	five: "5",
	six: "6",
	seven: "7",
	eight: "8",
	nine: "9",
};

export interface DigitRun {
	readonly start: number;
	readonly end: number;
	readonly digits: string;
}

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
}

interface Piece {
	seq: number;
	text: string;
	digits: string;
}

function wordsOf(raw: string): string[] {
	return [
		...raw
			.toLowerCase()
			.matchAll(/zero|oh|one|two|three|four|five|six|seven|eight|nine/g),
	].map((match) => WORD_DIGIT[match[0]] ?? "");
}

function digitsOfToken(raw: string): string {
	const text = raw.toLowerCase().replace(/\s+/g, " ");
	const repeat = text.startsWith("triple ")
		? 3
		: text.startsWith("double ")
			? 2
			: 1;
	const word = text.replace(/^(?:double|triple) /, "");
	if (/^\d+$/.test(word) && repeat === 1) return word;
	const gluedHead = word.match(
		/^((?:zero|oh|one|two|three|four|five|six|seven|eight|nine)+)(\d+)$/,
	);
	if (gluedHead?.[1] !== undefined && gluedHead[2] !== undefined)
		return `${wordsOf(gluedHead[1]).join("")}${gluedHead[2]}`;
	const gluedTail = word.match(
		/^(\d+)((?:zero|oh|one|two|three|four|five|six|seven|eight|nine)+)$/,
	);
	if (gluedTail?.[1] !== undefined && gluedTail[2] !== undefined)
		return `${gluedTail[1]}${wordsOf(gluedTail[2]).join("")}`;
	const one = WORD_DIGIT[word];
	return one === undefined ? "" : one.repeat(repeat);
}

/** Digit runs in `text`, joined across separators and fillers of at most 24 characters. */
export function digitRuns(text: string): DigitRun[] {
	const tokens = [...text.matchAll(TOKEN)].flatMap((match) => {
		const digits = digitsOfToken(match[0]);
		if (digits === "" || match.index === undefined) return [];
		return [
			{
				start: match.index,
				end: match.index + match[0].length,
				digits,
			},
		];
	});
	const runs: DigitRun[] = [];
	const gap = new RegExp(`^${GAP}$`, "i");
	for (const token of tokens) {
		const previous = runs[runs.length - 1];
		const between =
			previous === undefined ? "" : text.slice(previous.end, token.start);
		if (
			previous !== undefined &&
			between.length <= MAX_GAP_CHARS &&
			gap.test(between)
		) {
			runs[runs.length - 1] = {
				start: previous.start,
				end: token.end,
				digits: previous.digits + token.digits,
			};
		} else {
			runs.push({ ...token });
		}
	}
	return runs;
}

function digitOnly(text: string): boolean {
	if (text.trim() === "") return false;
	const stripped = text
		.replace(TOKEN, "")
		.replace(
			new RegExp(String.raw`[\s.,/\-!?]+|\b(?:${SEPARATOR}|${FILLER})\b`, "gi"),
			"",
		);
	return stripped.trim() === "";
}

const ABOUT_A_CARD = /\b(?:card|visa|mastercard|amex|credit|debit)\b/i;

/** A run that ends a sentence about a card: "my card is 4" before the rest of it. */
function beginsCard(text: string, run: DigitRun): boolean {
	return ABOUT_A_CARD.test(text) && !/[a-z0-9]/i.test(text.slice(run.end));
}

/** The earlier pieces of `all` whose digits with the newest piece's are exactly one card. */
function cardParts(all: readonly Piece[]): string[] {
	for (let from = 0; from < all.length - 1; from++) {
		const digits = all.slice(from).map((piece) => piece.digits);
		const { length } = digits.join("");
		if (
			length >= MIN_CARD_DIGITS &&
			length <= MAX_CARD_DIGITS &&
			passesLuhn(digits.join(""))
		)
			return digits.slice(0, -1);
	}
	return [];
}

function luhnWindows(digits: string): Array<{ start: number; end: number }> {
	const found: Array<{ start: number; end: number }> = [];
	for (let start = 0; start < digits.length; start++) {
		for (
			let length = MIN_CARD_DIGITS;
			length <= MAX_CARD_DIGITS && start + length <= digits.length;
			length++
		) {
			if (passesLuhn(digits.slice(start, start + length)))
				found.push({ start, end: start + length });
		}
	}
	return found;
}

/** Every digit run in `text` replaced by the card mark. */
export function redactDigitRuns(text: string): string {
	return text
		.replace(TOKEN, (token) =>
			digitsOfToken(token) === "" ? token : CARD_REDACTION_MARK,
		)
		.replace(
			new RegExp(
				String.raw`(?:${CARD_REDACTION_MARK.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})(?:[\s.,/\-!?]+${CARD_REDACTION_MARK.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})+`,
				"g",
			),
			CARD_REDACTION_MARK,
		)
		.replace(/\s+/g, " ")
		.trim();
}

function tail(pieces: Piece[]): Piece[] {
	let count = pieces.reduce((n, piece) => n + piece.digits.length, 0);
	const kept = [...pieces];
	while (count > TAIL_DIGITS && kept.length > 0) {
		const first = kept[0];
		if (first === undefined) break;
		if (first.digits.length <= count - TAIL_DIGITS) {
			count -= first.digits.length;
			kept.shift();
			continue;
		}
		kept[0] = {
			...first,
			digits: first.digits.slice(count - TAIL_DIGITS),
		};
		count = TAIL_DIGITS;
	}
	return kept;
}

/**
 * One call's rolling digit tail. `seq` is the caller's index for the input.
 */
export class CardDigitTrail {
	private pieces: Piece[] = [];
	private quiet = 0;

	push(seq: number, text: string): TrailPush {
		const runs = digitRuns(text);
		const live = this.pieces.reduce((n, piece) => n + piece.digits.length, 0);
		const kept = runs.filter(
			(run) =>
				run.digits.length >= START_RUN_DIGITS ||
				digitOnly(text) ||
				live > 0 ||
				beginsCard(text, run),
		);
		if (kept.length === 0) {
			this.quiet += 1;
			if (this.quiet >= QUIET_INPUTS_THAT_CLEAR) this.pieces = [];
			return { text, redactions: 0, burned: [], card_parts: [] };
		}
		this.quiet = 0;
		const fresh: Piece[] = [
			{
				seq,
				text,
				digits: kept.map((run) => run.digits).join(""),
			},
		];
		// "No, it's 416..." is a new number. Only a digit-only input, or one
		// whose digits start the text, continues a card split across turns.
		const prefix = text.slice(0, kept[0]?.start ?? 0);
		const continues =
			digitOnly(text) ||
			/^\[keypad:/i.test(text) ||
			(prefix.length <= MAX_GAP_CHARS &&
				new RegExp(`^${GAP}$`, "i").test(prefix));
		if (!continues) this.pieces = [];
		const all = [...this.pieces, ...fresh];
		const digits = all.map((piece) => piece.digits).join("");
		const priorLength = digits.length - (fresh[0]?.digits.length ?? 0);
		const windows = luhnWindows(digits).filter(
			(window) => window.end > priorLength,
		);
		if (windows.length === 0) {
			this.pieces = tail(all);
			return { text, redactions: 0, burned: [], card_parts: [] };
		}
		const burned = new Set<number>();
		all.forEach((piece, index) => {
			const start = all
				.slice(0, index)
				.reduce((n, item) => n + item.digits.length, 0);
			const end = start + piece.digits.length;
			if (windows.some((window) => start < window.end && end > window.start))
				burned.add(index);
		});
		const prior = new Map<number, string>();
		this.pieces.forEach((piece, index) => {
			if (burned.has(index)) prior.set(piece.seq, redactDigitRuns(piece.text));
		});
		const currentBurned = burned.has(this.pieces.length);
		this.pieces = tail(all.filter((_piece, index) => !burned.has(index)));
		return {
			text: currentBurned ? redactDigitRuns(text) : text,
			redactions: windows.length,
			burned: [...prior.entries()].map(([priorSeq, priorText]) => ({
				seq: priorSeq,
				text: priorText,
			})),
			card_parts: cardParts(all),
		};
	}

	/** The two-turn redactor rewrote an input already stored here. */
	noteRewrite(seq: number, text: string): void {
		const runs = digitRuns(text);
		const digits = runs.map((run) => run.digits).join("");
		this.pieces = this.pieces.filter((piece) => piece.seq !== seq);
		if (digits.length >= START_RUN_DIGITS || this.pieces.length > 0)
			this.pieces.push({ seq, text, digits });
		this.pieces = tail(this.pieces);
	}
}
