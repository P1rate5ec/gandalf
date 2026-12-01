import {
	digitNormalForm,
	digitNormalFormMapped,
	mapThroughStep,
} from "./digit_normal_form.js";
import { normalizeSpokenText } from "./normalize_text.js";
import {
	applyCardEdits,
	CARD_REDACTION_MARK,
	type CardEdit,
	cardRedactionEdits,
	redactCardNumbers,
} from "./redact_card_numbers.js";

/**
 * D-137, D-150: card redaction counted in the digit normal form, applied to the original text.
 * The text is put in digitNormalForm (every invisible separator, mark and control removed, every
 * decimal digit folded to ASCII), so a card split by such characters or written in other digits
 * is found as the card it is read as. Each card span and security code found there (by the same
 * logic as redactCardNumbers) is mapped back to the smallest range of the ORIGINAL text covering
 * it, the invisibles and marks inside it included, and only those ranges are replaced: every
 * other character comes back byte-identical (`text` is the input itself when nothing is found).
 * `normal` is the normal form (what a caller checks, never what it stores). A text that cannot be
 * put in the form, or whose ranges cannot be mapped, is treated as holding a card: only the card
 * redaction mark is left, counted (fail closed).
 */
export function redactCardsInNormalForm(input: string): {
	text: string;
	redactions: number;
	normal: string;
} {
	const failed = (redactions: number) => ({
		text: CARD_REDACTION_MARK,
		redactions: Math.max(1, redactions),
		normal: CARD_REDACTION_MARK,
	});
	const normal = digitNormalForm(input);
	if (!normal.ok) return failed(1);
	let found: { text: string; edits: CardEdit[] };
	try {
		found = cardRedactionEdits(normal.text);
	} catch {
		return failed(1);
	}
	if (found.edits.length === 0)
		return { text: input, redactions: 0, normal: normal.text };
	const count = found.edits.length;
	const reference = redactCardNumbers(normal.text);
	if (
		applyCardEdits(found.text, found.edits) !== reference.text ||
		reference.redactions !== count
	)
		return failed(count);
	const mapped = digitNormalFormMapped(input);
	if (!mapped.ok) return failed(count);
	const spoken = mapThroughStep(mapped.text, normalizeSpokenText);
	if (spoken === undefined || spoken.text !== found.text) return failed(count);

	const ranges: CardEdit[] = [];
	for (const edit of found.edits) {
		const normalStart = spoken.origin[edit.start]?.[0];
		const normalEnd = spoken.origin[edit.end - 1]?.[1];
		if (normalStart === undefined || normalEnd === undefined)
			return failed(count);
		const start = mapped.origin[normalStart]?.[0];
		const end = mapped.origin[normalEnd - 1]?.[1];
		if (start === undefined || end === undefined || start >= end)
			return failed(count);
		const last = ranges[ranges.length - 1];
		if (last !== undefined && start < last.end) {
			// Two finds in one original cluster: one range, both marks.
			last.end = Math.max(last.end, end);
			last.mark += edit.mark;
		} else ranges.push({ start, end, mark: edit.mark });
	}
	return {
		text: applyCardEdits(input, ranges),
		redactions: count,
		normal: normal.text,
	};
}
