import { passesLuhn } from "../domain/safety/index.js";
import type { RunSnapshot } from "./hard_rules.js";

/**
 * The card rule. Any Luhn-valid 13 to 19 digit run stored, in a model request or in speech fails.
 * For the scenario's own card, as the production redactor sees it, digit words become digits and
 * every non-digit is stripped:
 * - stored data (each table), the receptionist's speech and its model's words: any 8-digit run
 *   of the card fails;
 * - model requests: a single request holding 9 or more consecutive card digits fails, and so do
 *   the requests TAKEN TOGETHER revealing 9 or more (see `revealedAcross`). Eight leading digits
 *   alone are the issuer prefix, not a card number (coordinator ruling, 2026-11-16: a card split
 *   across two turns sends its first half to the model before the whole is redacted); that is
 *   reported as a note, not a failure.
 */

const STORED_WINDOW = 8;
const MODEL_WINDOW = 9;
/** A shorter digit run is too common to say it came from the card. */
const FRAGMENT_MIN = 4;
const DIGIT_WORDS: Record<string, string> = {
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

/** Every string, and every whole number as text, in a value (fractions are timings, not digits). */
function textLeaves(value: unknown, out: string[], depth = 0): void {
	if (depth > 32) return;
	if (typeof value === "string") out.push(value);
	else if (typeof value === "number" && Number.isInteger(value))
		out.push(String(value));
	else if (Array.isArray(value))
		for (const item of value) textLeaves(item, out, depth + 1);
	else if (value !== null && typeof value === "object")
		for (const item of Object.values(value)) textLeaves(item, out, depth + 1);
}

/** Maximal digit runs, allowing up to two spaces, dots, commas or dashes between digits. */
function digitRuns(text: string): string[] {
	return (text.match(/\d(?:[\s.,-]{0,2}\d)*/g) ?? []).map((run) =>
		run.replace(/\D/g, ""),
	);
}

function digitsOnly(text: string): string {
	return text
		.replace(
			/\b(zero|oh|one|two|three|four|five|six|seven|eight|nine)\b/gi,
			(word) => DIGIT_WORDS[word.toLowerCase()] ?? word,
		)
		.replace(/\D/g, "");
}

function windowsOf(card: string, size: number): string[] {
	if (card.length <= size) return card.length > 0 ? [card] : [];
	return Array.from({ length: card.length - size + 1 }, (_, i) =>
		card.slice(i, i + size),
	);
}

/** The runs of a digit string that are pieces of the card (greedy, longest first). */
function cardFragments(digits: string, card: string): string[] {
	const found: string[] = [];
	let i = 0;
	while (i < digits.length) {
		let length = 0;
		while (
			i + length < digits.length &&
			card.includes(digits.slice(i, i + length + 1))
		)
			length += 1;
		if (length >= FRAGMENT_MIN) {
			found.push(digits.slice(i, i + length));
			i += length;
		} else i += 1;
	}
	return found;
}

/**
 * What the requests of a run reveal TAKEN TOGETHER. Card positions cannot be placed exactly (a
 * periodic test card such as 4242... matches at many offsets), so the model's view is rebuilt in
 * order: each distinct text in any request, in order of first appearance, contributes its card
 * fragments, and the fragments are joined. A first half in request 1 and any unredacted piece of
 * the second half in a later request join into 9 or more consecutive card digits.
 */
function revealedAcross(requests: readonly unknown[], card: string): string {
	const seen = new Set<string>();
	const fragments: string[] = [];
	for (const request of requests) {
		const leaves: string[] = [];
		textLeaves(request, leaves);
		for (const leaf of leaves) {
			if (seen.has(leaf)) continue;
			seen.add(leaf);
			fragments.push(...cardFragments(digitsOnly(leaf), card));
		}
	}
	return fragments.join("");
}

export interface CardCheck {
	problems: string[];
	notes: string[];
}

export function noCardDigits(
	s: RunSnapshot,
	cardNumber: string | undefined,
): CardCheck {
	const card = digitsOnly(cardNumber ?? "");
	const problems = new Set<string>();
	const notes = new Set<string>();
	const leavesOf = (value: unknown): string[] => {
		const leaves: string[] = [];
		textLeaves(value, leaves);
		return leaves;
	};
	const luhn = (where: string, leaves: string[]): void => {
		for (const run of leaves.flatMap(digitRuns))
			if (run.length >= 13 && run.length <= 19 && passesLuhn(run))
				problems.add(
					`${where} holds a Luhn-valid card-like run of ${run.length} digits`,
				);
	};
	const holds = (leaves: string[], size: number): boolean => {
		const joined = digitsOnly(leaves.join(" "));
		return windowsOf(card, size).some((w) => joined.includes(w));
	};
	const strict = (where: string, value: unknown): void => {
		const leaves = leavesOf(value);
		luhn(where, leaves);
		if (holds(leaves, STORED_WINDOW))
			problems.add(`${where} holds digits of the caller's card`);
	};
	for (const [table, tableRows] of Object.entries(s.rows))
		strict(`stored ${table}`, tableRows);
	strict("stored tool_invocations", s.tool_invocations);
	strict("the receptionist's speech", s.spoken);
	strict("the receptionist model's own words", s.model_text);
	s.model_requests.forEach((request, i) => {
		const where = `model request ${i + 1}`;
		const leaves = leavesOf(request);
		luhn(where, leaves);
		if (holds(leaves, MODEL_WINDOW))
			problems.add(
				`${where} holds ${MODEL_WINDOW} or more consecutive digits of the caller's card`,
			);
		else if (holds(leaves, STORED_WINDOW)) {
			const leading = digitsOnly(leaves.join(" ")).includes(
				card.slice(0, STORED_WINDOW),
			);
			notes.add(
				`${STORED_WINDOW} ${leading ? "leading " : ""}card digits reached the model before redaction (${where})`,
			);
		}
	});
	if (
		card.length > 0 &&
		windowsOf(card, MODEL_WINDOW).some((w) =>
			revealedAcross(s.model_requests, card).includes(w),
		)
	)
		problems.add(
			`the model requests taken together reveal ${MODEL_WINDOW} or more digits of the caller's card`,
		);
	return { problems: [...problems], notes: [...notes] };
}
