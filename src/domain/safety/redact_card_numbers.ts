import {
	CARD_MARK,
	hasCardWord,
	isEdgeFiller,
	joinsBefore,
	renderMasked,
	screenItems,
	separatorRunsOf,
	type Span as TextSpan,
} from "./card_windows.js";
import { passesLuhn } from "./luhn.js";
import { cardNormalForm } from "./normalize_text.js";

export { passesLuhn } from "./luhn.js";

/**
 * Card-number redaction (R-15, T-08; RD-2, D-132). The text is first put in normal form
 * (normalizeCardText: D-137 digitNormalForm, then normalizeSpokenText) and the RETURNED text is that
 * normalised text with redactions applied, so
 * what is stored is exactly what was checked. The rules are RD-2's one rule set
 * (card_windows.ts): Luhn windows of 13 to 19 caller digits in one run, the phone barrier, the
 * continuation within 19 digits, and the touched phone masked whole. A number split across two
 * caller turns is handled by detectCrossTurnCard; across a whole call by CardScreen.
 */

export const CARD_REDACTION_MARK = CARD_MARK;
export const SECURITY_CODE_REDACTION_MARK = "[security code removed]";

const MIN_CARD_DIGITS = 13;
const MAX_CARD_DIGITS = 19;
/** Main's separator words, kept for the contact-data mask (mask_contact_data.ts). */
export const SEPARATOR_WORDS = "dash|hyphen|slash|dot|and|then|space|comma";
export type Group = { start: number; end: number; digits: string };
export type Span = { start: number; end: number };

/**
 * The last group of the window that starts at group `from` and holds exactly `count` digits,
 * when that window passes the Luhn check; -1 when there is no such window.
 */
function windowEnd(run: readonly Group[], from: number, count: number): number {
	let digits = "";
	for (let to = from; to < run.length; to++) {
		digits += run[to]?.digits ?? "";
		if (digits.length > count) return -1;
		if (digits.length === count) return passesLuhn(digits) ? to : -1;
	}
	return -1;
}

/**
 * Spans of Luhn-valid windows in one run, in text order. The rule is unchanged: the longest
 * window wins, then the earliest, and the same rule then holds on the groups left of it and right
 * of it. N1: found in one pass per card length, longest first, each pass from the left, taking a
 * window when none of its groups is already in a taken one. That picks the same windows as
 * scanning the run for its best window and then each side again, without scanning any group more
 * than once per length, so the work grows with the run's length and not with its square.
 * Exported for the proofs (tests/unit/card_redaction/); RD-2's rules (card_windows.ts) no longer
 * use it.
 */
export function findCardSpans(run: readonly Group[]): Span[] {
	const taken = new Uint8Array(run.length); // 1: the group is inside a taken window
	const lastOf = new Int32Array(run.length).fill(-1); // by first group: the window's last group
	for (let count = MAX_CARD_DIGITS; count >= MIN_CARD_DIGITS; count--) {
		for (let from = 0; from < run.length; from++) {
			if (taken[from] === 1) continue;
			const to = windowEnd(run, from, count);
			if (to < 0 || taken.subarray(from, to + 1).includes(1)) continue;
			taken.fill(1, from, to + 1);
			lastOf[from] = to;
		}
	}
	const spans: Span[] = [];
	for (let from = 0; from < run.length; from++) {
		const first = run[from];
		const last = run[lastOf[from] ?? -1];
		if (first && last) spans.push({ start: first.start, end: last.end });
	}
	return spans;
}

const CODE_LABEL = "(?:cvv2?|cvc2?|cid|security code|verification code)";
const CODE_AFTER_LABEL = new RegExp(
	String.raw`\b(${CODE_LABEL})\b((?:\s+(?:number|code))?(?:\s+is)?[\s:,#-]*)(\d{3,4})\b`,
	"gi",
);
const CODE_BEFORE_LABEL = new RegExp(
	String.raw`\b\d{3,4}\b(?=\s*(?:is\s+)?(?:the\s+|my\s+)?${CODE_LABEL}\b)`,
	"gi",
);

function redactSecurityCodes(text: string): { text: string; count: number } {
	let count = 0;
	const afterLabel = text.replace(
		CODE_AFTER_LABEL,
		(_match, label: string, middle: string) => {
			count++;
			return `${label}${middle}${SECURITY_CODE_REDACTION_MARK}`;
		},
	);
	const result = afterLabel.replace(CODE_BEFORE_LABEL, () => {
		count++;
		return SECURITY_CODE_REDACTION_MARK;
	});
	return { text: result, count };
}

/**
 * Replace card windows with a marker (RD-2's rules for one text). A labelled 3-4 digit security
 * code is redacted only when the same text also held a card window. `redactions` counts marks plus
 * security codes. D-137: the text is first put in digitNormalForm (through cardNormalForm); a text
 * that has no such form is replaced, whole, by the mark (fail closed, one redaction).
 */
export function redactCardNumbers(input: string): {
	text: string;
	redactions: number;
} {
	const form = cardNormalForm(input);
	if (!form.ok) return { text: CARD_REDACTION_MARK, redactions: 1 };
	const text = form.text;
	const [item] = screenItems([{ text, kind: "speech" }]).items;
	if (item === undefined || item.spans.length === 0)
		return { text, redactions: 0 };
	const output = renderMasked(text, item.spans);
	const marks =
		output.split(CARD_REDACTION_MARK).length -
		text.split(CARD_REDACTION_MARK).length;
	if (!item.windowed) return { text: output, redactions: marks };
	const codes = redactSecurityCodes(output);
	return { text: codes.text, redactions: marks + codes.count };
}

/** A security code beside a card window in the same text. */
export function redactCodesBesideCard(text: string): string {
	return redactSecurityCodes(text).text;
}

/** How far a mark already in a text reaches into the next turn's digits: 19 less the shortest window. */
const MARK_REACH = 19 - 13;

/**
 * R-15 extended: a card number split across two consecutive caller turns, each already redacted
 * on its own. The two turns are screened as one run (RD-2's item join), so both come back
 * normalised with every masked part replaced by CARD_REDACTION_MARK (redactions = 1); otherwise
 * both come back unchanged with redactions 0. A mark already in a turn stands for digits that are
 * gone: the other turn's digits beside it are masked up to the reach a window would still have
 * (6 digits), never into a complete phone.
 */
export function detectCrossTurnCard(
	previous: string,
	current: string,
): { previous: string; current: string; redactions: number } {
	const formBefore = cardNormalForm(previous);
	const formAfter = cardNormalForm(current);
	// D-137, fail closed: a turn with no digit normal form goes whole.
	if (!formBefore.ok || !formAfter.ok)
		return {
			previous: formBefore.ok ? previous : CARD_REDACTION_MARK,
			current: formAfter.ok ? current : CARD_REDACTION_MARK,
			redactions: 1,
		};
	const before = formBefore.text;
	const after = formAfter.text;
	const screen = screenItems([
		{ text: before, kind: "speech" },
		{ text: after, kind: "speech" },
	]);
	const spansBefore = [...(screen.items[0]?.spans ?? [])];
	const spansAfter = [...(screen.items[1]?.spans ?? [])];
	spansAfter.push(...besideMark(before, after, "forward"));
	spansBefore.push(...besideMark(before, after, "back"));
	const outBefore = renderMasked(before, spansBefore);
	const outAfter = renderMasked(after, spansAfter);
	if (outBefore === before && outAfter === after)
		return { previous, current, redactions: 0 };
	return { previous: outBefore, current: outAfter, redactions: 1 };
}

/** The digits beside a mark in the other turn (see detectCrossTurnCard). */
function besideMark(
	before: string,
	after: string,
	direction: "forward" | "back",
): TextSpan[] {
	const runsBefore = separatorRunsOf(before);
	const runsAfter = separatorRunsOf(after);
	if (direction === "forward") {
		const mark = before.lastIndexOf(CARD_REDACTION_MARK);
		const head = runsAfter[0];
		const lastGroup = runsBefore.at(-1)?.at(-1);
		if (
			mark < 0 ||
			head === undefined ||
			(lastGroup !== undefined && lastGroup.start > mark)
		)
			return [];
		if (!isEdgeFiller(before.slice(mark + CARD_REDACTION_MARK.length)))
			return [];
		const firstGroup = head[0];
		if (
			firstGroup === undefined ||
			!joinsBefore(after.slice(0, firstGroup.start), true)
		)
			return [];
		const out: TextSpan[] = [];
		let count = 0;
		for (const group of head) {
			if (group.phone || count >= MARK_REACH) break;
			out.push({ start: group.start, end: group.end });
			count += group.digits.length;
		}
		return out;
	}
	const mark = after.indexOf(CARD_REDACTION_MARK);
	const tail = runsBefore.at(-1);
	const firstAfter = runsAfter[0]?.[0];
	if (
		mark < 0 ||
		tail === undefined ||
		(firstAfter !== undefined && firstAfter.start < mark)
	)
		return [];
	if (
		!joinsBefore(
			after.slice(0, mark),
			hasCardWord(before) || hasCardWord(after),
		)
	)
		return [];
	const out: TextSpan[] = [];
	let count = 0;
	for (const group of [...tail].reverse()) {
		if (group.phone || count >= MARK_REACH) break;
		out.push({ start: group.start, end: group.end });
		count += group.digits.length;
	}
	return out;
}
