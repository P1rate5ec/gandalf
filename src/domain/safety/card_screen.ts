import { isCardShaped } from "./card_brands.js";
import { aboutACard } from "./card_stream.js";
import { redactTensCards } from "./card_tens.js";
import {
	CARD_MARK,
	type CardFound,
	type ItemKind,
	renderMasked,
	type Span,
	screenItems,
	separatorRunsOf,
} from "./card_windows.js";
import { cardNormalForm } from "./normalize_text.js";
import { redactCodesBesideCard } from "./redact_card_numbers.js";

/*
 * The one screen a caller's inputs pass on their way in (the session's and the carrier's own
 * spool). RD-2 (D-132): every input of the call is screened with the one rule set
 * (card_windows.ts) together with the inputs a new one can still join, so a card in one input, a
 * card split over turns or keypad entries, and a phone completed by later digits are all the same
 * rules. What an input may be kept as only ever loses digits: an earlier input that a later one
 * masks is rewritten (`burned`). The card said as tens stays its own check (card_tens.ts). When a
 * card completes it names its digits, so that one step after it withdraws them from everywhere
 * else (src/receptionist/card_withdrawal.ts). `guardCallerCardTexts` is the last check on what was
 * decided here, with the same rules.
 */

export interface Screened {
	/** The input as it may be kept. */
	readonly text: string;
	/** Cards and security codes removed from it, or found across inputs with it. */
	readonly redactions: number;
	/** Earlier inputs to be rewritten. */
	readonly burned: readonly { seq: number; text: string }[];
	/** The digits of each payment card completed by this input, as the caller gave them. */
	readonly cards: readonly string[];
	/**
	 * The digits of everything redacted here, card or chance: a phone read back but not yet
	 * confirmed that holds seven of them in a row is asked for again (S-1). Never stored.
	 */
	readonly burned_digits: readonly string[];
	/**
	 * RD-N32: a complete phone the caller said was masked whole by rule D (in this input or an
	 * earlier one it burned), so the note can say a number was removed. Holds no digit.
	 */
	readonly phone_masked: boolean;
	/**
	 * This input's own digits hold a taken window's digit (or a card said in tens). False when it
	 * was masked only by continuation. Not how a key is read: that is `answer_key`.
	 */
	readonly windowed: boolean;
	/**
	 * Rule K: a keypad entry of one key, 1 or 2 (a # or * may follow), read as that key: set only
	 * when (a) a card was complete before it and (b) it completes no card. Undefined: card entry
	 * (or not such a key). It decides only how the key is read, never what is masked.
	 */
	readonly answer_key: "1" | "2" | undefined;
}

/** What an input with no digit normal form is kept as (D-137). */
const FAIL_CLOSED: Screened = {
	text: CARD_MARK,
	redactions: 1,
	burned: [],
	cards: [],
	burned_digits: [],
	phone_masked: false,
	windowed: true,
	answer_key: undefined,
};

/** One key, 1 or 2, and at most a # or * after it. */
const LONE_KEY = /^([12])[#*]?$/;

/** A thirteen-digit window names a card only when whole inputs make it (a phone and three keys). */
const MIN_NAMED_CARD = 14;
/** The trail keeps at most this many inputs and digits of a live run (the rest can join no window). */
const MAX_LIVE_INPUTS = 48;
const MAX_LIVE_DIGITS = 160;
const PIECE_DIGITS = 4;

interface Input {
	readonly seq: number;
	readonly text: string;
	readonly kind: ItemKind;
	/** Said in a sentence about a card (the tens check). */
	readonly about: boolean;
	spans: Span[];
	digits: number;
	/** A card window was in it: a labelled security code beside it goes too. */
	codes: boolean;
	phone: boolean;
}

function render(input: Input): string {
	let text = renderMasked(input.text, input.spans);
	if (input.kind === "speech")
		text = redactTensCards(text, input.about).text.replace(/\s+/g, " ").trim();
	return input.codes ? redactCodesBesideCard(text) : text;
}

function sameSpans(a: readonly Span[], b: readonly Span[]): boolean {
	return (
		a.length === b.length &&
		a.every((span, i) => span.start === b[i]?.start && span.end === b[i]?.end)
	);
}

/** Spec L (finding 4): linear, keyed by start and end, not a search per span. */
function union(a: readonly Span[], b: readonly Span[]): Span[] {
	const out = [...a];
	const seen = new Set(a.map((span) => `${span.start}:${span.end}`));
	for (const span of b) {
		const key = `${span.start}:${span.end}`;
		if (seen.has(key)) continue;
		seen.add(key);
		out.push(span);
	}
	return out.sort((x, y) => x.start - y.start);
}

export class CardScreen {
	private live: Input[] = [];
	/** Card words were said in inputs the trail no longer keeps. */
	private cardLive = false;

	/** `seq` is the caller's index for the input; a keypad entry is its keys. */
	push(seq: number, raw: string, kind: "speech" | "keypad"): Screened {
		const form = cardNormalForm(raw);
		// D-137, fail closed: an input with no digit normal form is kept as the mark alone, read
		// as holding a card, and never joins the trail (its digits are unknown).
		if (!form.ok) return FAIL_CLOSED;
		const text = form.text.replace(/\s+/g, " ").trim();
		const about =
			kind === "speech" &&
			(aboutACard(text) ||
				this.live.some((input) => aboutACard(input.text)) ||
				this.cardLive);
		const fresh: Input = {
			seq,
			text,
			kind,
			about,
			spans: [],
			digits: 0,
			codes: false,
			phone: false,
		};
		this.live.push(fresh);
		const screen = screenItems(
			this.live.map((input) => ({ text: input.text, kind: input.kind })),
			{ card_live: this.cardLive },
		);
		const before = this.live.map((input) => render(input));
		const newCards = screen.cards.filter((card) =>
			card.items.includes(this.live.length - 1),
		);
		const burnedDigits: string[] = [];
		let phone = false;
		this.live.forEach((input, index) => {
			const out = screen.items[index];
			if (out === undefined) return;
			input.digits = out.digits.length;
			const spans = union(input.spans, out.spans);
			// A whole earlier input that is a piece of a card completed now goes too (main's forget).
			if (
				index < this.live.length - 1 &&
				pieceOf(
					out.digits,
					newCards.filter((card) => card.named),
				)
			) {
				const starts = new Set(spans.map((span) => span.start));
				for (const span of wholeSpans(input.text))
					if (!starts.has(span.start)) spans.push(span);
			}
			const changed =
				!sameSpans(spans, input.spans) || (out.windowed && !input.codes);
			input.spans = spans.sort((x, y) => x.start - y.start);
			input.codes ||= out.windowed;
			if (out.phone_masked && !input.phone) phone = true;
			input.phone ||= out.phone_masked;
			if (changed && input.spans.length > 0) burnedDigits.push(out.digits);
		});
		const burned: { seq: number; text: string }[] = [];
		this.live.forEach((input, index) => {
			if (input === fresh) return;
			const now = render(input);
			if (now !== before[index]) burned.push({ seq: input.seq, text: now });
		});
		const kept = render(fresh);
		const cards = [
			...new Set(
				newCards
					.filter(
						(card) =>
							card.named &&
							isCardShaped(card.digits) &&
							(card.whole || card.digits.length >= MIN_NAMED_CARD),
					)
					.map((card) => card.digits),
			),
		];
		const tens =
			kind === "speech"
				? redactTensCards(renderMasked(fresh.text, fresh.spans), about).cards
				: [];
		for (const card of tens) if (!cards.includes(card)) cards.push(card);
		const marks = (kept.match(/\[card number removed\]/g) ?? []).length;
		const codes = (kept.match(/\[security code removed\]/g) ?? []).length;
		const digits = burnedDigits.join("");
		// F1, F2: what belongs to this input is read by its index before the trail is trimmed.
		const windowed =
			(screen.items[this.live.indexOf(fresh)]?.windowed ?? false) ||
			tens.length > 0;
		const lone = kind === "keypad" ? LONE_KEY.exec(text)?.[1] : undefined;
		const answer_key =
			(lone === "1" || lone === "2") &&
			screen.last.card_before &&
			!screen.last.completes_card
				? lone
				: undefined;
		this.trim(screen.live_from);
		return {
			text: kept,
			// As main counted: one per window found, a card across inputs once.
			redactions: marks + codes + (marks === 0 && burned.length > 0 ? 1 : 0),
			burned,
			cards,
			burned_digits: [
				...new Set([...(digits === "" ? [] : [digits]), ...cards]),
			],
			phone_masked: phone,
			windowed,
			answer_key,
		};
	}

	/** Inputs before the live run can join no later window. */
	private trim(from: number): void {
		// A new run began: card words said before it are no longer live.
		if (from > 0) this.cardLive = false;
		this.live = this.live.slice(from);
		let digits = 0;
		let keep = this.live.length;
		for (let index = this.live.length - 1; index >= 0; index--) {
			digits += this.live[index]?.digits ?? 0;
			if (
				digits > MAX_LIVE_DIGITS ||
				this.live.length - index > MAX_LIVE_INPUTS
			)
				break;
			keep = index;
		}
		if (keep > 0 && keep < this.live.length) {
			this.cardLive ||= this.live
				.slice(0, keep)
				.some((input) => aboutACard(input.text));
			this.live = this.live.slice(keep);
		}
	}
}

/** Every digit group of a text (a piece of a card goes whole). */
function wholeSpans(text: string): Span[] {
	return separatorRunsOf(text)
		.flat()
		.map((group) => ({ start: group.start, end: group.end }));
}

function pieceOf(digits: string, cards: readonly CardFound[]): boolean {
	return (
		digits.length >= PIECE_DIGITS &&
		cards.some(
			(card) => isCardShaped(card.digits) && card.digits.includes(digits),
		)
	);
}
