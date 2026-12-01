import { digitNormalForm } from "./digit_normal_form.js";
import {
	CARD_REDACTION_MARK,
	redactCardNumbers,
} from "./redact_card_numbers.js";

/**
 * D-137: card redaction of a text in its digit normal form. The text is put in digitNormalForm
 * first (every invisible separator, mark and control removed, every decimal digit folded to
 * ASCII), so a card split by such characters or written in other digits is counted as the card
 * it is read as. `normal` is that form (what a caller keeps when nothing was removed), `text`
 * the form with the card numbers out. A text that cannot be put in the form is treated as
 * holding a card: only the card redaction mark is left, counted once (fail closed).
 */
export function redactCardsInNormalForm(input: string): {
	text: string;
	redactions: number;
	normal: string;
} {
	const normal = digitNormalForm(input);
	if (!normal.ok)
		return {
			text: CARD_REDACTION_MARK,
			redactions: 1,
			normal: CARD_REDACTION_MARK,
		};
	const redacted = redactCardNumbers(normal.text);
	return {
		text: redacted.text,
		redactions: redacted.redactions,
		normal: normal.text,
	};
}
