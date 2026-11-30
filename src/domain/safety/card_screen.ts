import { isCardShaped } from "./card_brands.js";
import { aboutACard, CardDigitTrail } from "./card_stream.js";
import { redactTensCards } from "./card_tens.js";
import {
	cardNumbersIn,
	redactCardNumbers,
	splitCardAcross,
} from "./redact_card_numbers.js";

/*
 * The one screen a caller's inputs pass on their way in (the session's and the carrier's own
 * spool): the card in one input, the card split over two spoken ones, the card said as tens, and
 * the card in parts over the call. When a card completes it names its digits, so that one step
 * after it withdraws them from everywhere else (src/receptionist/card_withdrawal.ts). A rule that
 * holds digits back BEFORE a card is complete belongs here too: this is where every input's text
 * is decided, and `guardCallerCardTexts` is the last check on what was decided.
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
}

/**
 * A window that is not made of whole groups (D-118: it ends inside one, or starts after a run-together
 * 1 / +cc) names a card only from fourteen digits: a phone and a few more digits pass for a
 * thirteen-digit card too often (S-4), as the trail's windows of a card's shape. It is redacted all
 * the same.
 */
const namesACard = (window: { digits: string; whole: boolean }): boolean =>
	window.whole || window.digits.length > 13;

export class CardScreen {
	private readonly trail = new CardDigitTrail();
	/** The previous input, when it was speech. */
	private last: { seq: number; text: string } | undefined;

	/** `seq` is the caller's index for the input; a keypad entry is its keys. */
	push(seq: number, raw: string, kind: "speech" | "keypad"): Screened {
		const single = redactCardNumbers(raw);
		let text = single.text.replace(/\s+/g, " ").trim();
		let { redactions } = single;
		const found = redactions > 0 ? cardNumbersIn(raw) : [];
		/** Every window removed, card or chance, in the order found. */
		const windows = new Set(found.map((w) => w.digits));
		const cards = new Set(found.filter(namesACard).map((w) => w.digits));
		const burned_digits = new Set<string>();
		const burned = new Map<number, string>();
		const { last } = this;
		if (kind === "speech") {
			const tens = redactTensCards(
				text,
				aboutACard(text) || this.trail.aboutCard,
			);
			text = tens.text;
			redactions += tens.cards.length;
			for (const card of tens.cards) {
				windows.add(card);
				cards.add(card);
			}
			const split =
				last === undefined ? undefined : splitCardAcross(last.text, text);
			if (last !== undefined && split !== undefined) {
				text = split.current;
				redactions++;
				// A mark continued into this input (D-126) is no new window.
				if (split.digits !== "") windows.add(split.digits);
				if (namesACard(split)) cards.add(split.digits);
				burned.set(last.seq, split.previous);
				this.trail.noteRewrite(last.seq, split.previous);
			}
		}
		const streamed = this.trail.push(seq, text, kind === "keypad");
		text = streamed.text;
		redactions += streamed.redactions;
		for (const card of streamed.cards) {
			windows.add(card);
			cards.add(card);
		}
		if (streamed.digits !== "") burned_digits.add(streamed.digits);
		for (const window of windows) burned_digits.add(window);
		for (const item of streamed.burned) burned.set(item.seq, item.text);
		// A Luhn-valid run of no card's shape is redacted, and names nothing to withdraw.
		for (const card of cards) if (!isCardShaped(card)) cards.delete(card);
		for (const item of this.trail.forget([...cards]))
			if (item.seq !== seq) burned.set(item.seq, item.text);
		this.last = kind === "speech" ? { seq, text } : undefined;
		return {
			text,
			redactions,
			burned: [...burned].map(([s, t]) => ({ seq: s, text: t })),
			cards: [...cards],
			burned_digits: [...burned_digits],
		};
	}
}
